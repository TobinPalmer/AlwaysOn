//! Selection of complete, ready application trees from a single activation snapshot.
//! Side-effect free: the caller must recheck identities on retained process handles.
use std::collections::{HashMap, HashSet};

use crate::locked_in_classify::{classify, Decision, Policy, ProcessFacts};
use crate::locked_in_snapshot::ProcessIdentity;

#[derive(Clone, Debug)]
pub struct TreeRecord {
    pub facts: ProcessFacts,
    pub identity: Option<ProcessIdentity>,
    /// Whether this process has a top-level window; `None` means the check failed.
    pub has_window: Option<bool>,
    /// Whether this process currently owns an active NVIDIA GPU context.
    pub gpu_active: bool,
}

#[derive(Clone, Debug)]
pub struct AppGroup {
    pub root: ProcessIdentity,
    /// Root first, so it cannot spawn a new child while its existing tree is paused.
    pub members: Vec<ProcessIdentity>,
    pub gpu_active: bool,
}

#[derive(Default, Debug)]
pub struct TreeSelection {
    pub groups: Vec<AppGroup>,
    pub skipped: HashMap<String, usize>,
}

fn boundary(p: &ProcessFacts) -> bool {
    p.name.as_deref().is_some_and(|n| ["explorer.exe", "system", "services.exe"].iter().any(|s| n.eq_ignore_ascii_case(s)))
}

fn under_windows(p: &ProcessFacts, windows: &str) -> bool {
    let Some(path) = p.executable.as_deref() else { return true };
    let path = crate::locked_in_classify::normalize_path(path);
    let root = crate::locked_in_classify::normalize_path(windows).trim_end_matches('\\').to_owned() + "\\";
    path.starts_with(&root)
}

/// Select whole app trees (visible, hidden-workspace, tray, and GPU-active user apps).
/// Any new/starting root (<60s), spawning child (<10s), inaccessible, unresponsive,
/// protected, service or unknown member rejects the whole tree rather than pausing part of it.
/// `activation` is the identity set recorded at the instant the user enabled the mode.
pub fn select_trees(records: &[TreeRecord], activation: &HashSet<ProcessIdentity>, windows: &str) -> TreeSelection {
    let mut out = TreeSelection::default();
    let mut index = HashMap::new();
    for (i, r) in records.iter().enumerate() {
        if index.insert(r.facts.pid, i).is_some() {
            out.skipped.insert("duplicate_pid".into(), 1);
            return out;
        }
    }
    let facts: Vec<_> = records.iter().map(|r| r.facts.clone()).collect();
    // The caller gathers only same-user interactive process facts. Approval here
    // is scoped to this snapshot and still subject to all protected-tree checks.
    let approved: HashSet<String> = records.iter().filter_map(|r| r.facts.executable.clone()).collect();
    let policy = Policy { approved_executables: approved, minimum_age_seconds: 60 };
    let mut selected = HashSet::new();

    for (root_i, root) in records.iter().enumerate() {
        if root.has_window.is_none() || boundary(&root.facts) || under_windows(&root.facts, windows) { continue; }
        if root.has_window == Some(true) && root.facts.ready != Some(true) { continue; }
        if root.facts.same_interactive_user != Some(true) || root.facts.is_service != Some(false) { continue; }
        if !root.facts.age_seconds.is_some_and(|a| a >= 60) { continue; }
        let Some(root_id) = root.identity.clone() else { continue };
        if root_id.pid != root.facts.pid || !activation.contains(&root_id) { continue; }

        // Walk live ancestors: reject reused/missing PID metadata or cycles, and
        // skip child processes whose parent is already a non-boundary user app root.
        let mut cursor = root_i;
        let mut seen = HashSet::new();
        let mut has_user_ancestor = false;
        let mut chain_ok = true;
        let mut exited_top_parent = false;
        loop {
            let current = &records[cursor];
            if !seen.insert(current.facts.pid) { chain_ok = false; break; }
            if cursor != root_i && !boundary(&current.facts) && !under_windows(&current.facts, windows)
                && current.facts.is_service == Some(false) && current.facts.same_interactive_user == Some(true)
            {
                has_user_ancestor = true;
            }
            if boundary(&current.facts) { break; }
            let Some(parent) = current.facts.parent_pid else { chain_ok = false; break };
            if parent == 0 { break; }
            let Some(&parent_i) = index.get(&parent) else {
                // Exited launcher (e.g., Firefox/Raycast started from a transient parent).
                if current.facts.same_interactive_user == Some(true) && current.facts.is_service == Some(false) {
                    if cursor == root_i { exited_top_parent = true; }
                    break;
                }
                chain_ok = false;
                break;
            };
            let (Some(child_id), Some(parent_id)) = (&current.identity, &records[parent_i].identity) else { chain_ok = false; break };
            if parent_id.start_ticks > child_id.start_ticks { chain_ok = false; break; }
            cursor = parent_i;
        }
        if !chain_ok || has_user_ancestor {
            *out.skipped.entry(if has_user_ancestor { "nested_window" } else { "incomplete_ancestry" }.into()).or_insert(0) += 1;
            continue;
        }

        let mut group = vec![root_i];
        let mut position = 0;
        let mut group_ok = true;
        while position < group.len() {
            let parent_i = group[position];
            let parent = &records[parent_i];
            for (child_i, child) in records.iter().enumerate().filter(|(_, c)| c.facts.parent_pid == Some(parent.facts.pid)) {
                if group.contains(&child_i) { group_ok = false; break; }
                let (Some(parent_id), Some(child_id)) = (&parent.identity, &child.identity) else { group_ok = false; break };
                if child_id.start_ticks < parent_id.start_ticks || !activation.contains(child_id) { group_ok = false; break; }
                group.push(child_i);
            }
            if !group_ok { break; }
            position += 1;
        }
        if group_ok {
            let mut group_facts = facts.clone();
            if exited_top_parent {
                group_facts[root_i].parent_pid = Some(0);
            }
            for &i in &group {
                let r = &records[i];
                // Windowless/hidden-workspace processes inherit readiness unless
                // they own an unresponsive window; children of a mature root
                // (>=60s) must still be >=10s old so spawning helpers aren't frozen.
                if r.has_window == Some(false) { group_facts[i].ready = Some(true); }
                if i != root_i && r.facts.age_seconds.is_some_and(|a| a >= 10 && a < 60) {
                    group_facts[i].age_seconds = Some(60);
                }
                if r.has_window.is_none() || under_windows(&r.facts, windows)
                    || r.identity.as_ref().is_none_or(|id| id.pid != r.facts.pid || !activation.contains(id))
                    || classify(r.facts.pid, &group_facts, &policy) != Decision::Eligible
                { group_ok = false; break; }
            }
        }
        if !group_ok || group.iter().any(|i| selected.contains(&records[*i].facts.pid)) {
            *out.skipped.entry("unsafe_or_overlapping_tree".into()).or_insert(0) += 1;
            continue;
        }
        let gpu_active = group.iter().any(|i| records[*i].gpu_active);
        let members: Vec<_> = group.iter().filter_map(|i| records[*i].identity.clone()).collect();
        selected.extend(members.iter().map(|id| id.pid));
        out.groups.push(AppGroup { root: root_id, members, gpu_active });
    }
    // Pause GPU-active trees first so GPU compute/graphics workloads stop immediately.
    out.groups.sort_by_key(|g| !g.gpu_active);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rec(pid: u32, parent: u32, name: &str, window: bool) -> TreeRecord {
        TreeRecord { facts: ProcessFacts { pid, parent_pid: Some(parent), name: Some(name.into()),
            executable: Some(format!("C:\\Apps\\{name}")), age_seconds: Some(120), existed_at_activation: true,
            same_interactive_user: Some(true), is_service: Some(false), ready: Some(window) },
            identity: Some(ProcessIdentity { pid, start_ticks: pid as i64 }), has_window: Some(window), gpu_active: false }
    }
    fn fixture() -> Vec<TreeRecord> {
        vec![rec(1, 0, "explorer.exe", true), rec(2, 1, "editor.exe", true), rec(3, 2, "renderer.exe", false)]
    }
    fn choose(r: &[TreeRecord]) -> TreeSelection {
        let baseline = r.iter().filter_map(|x| x.identity.clone()).collect();
        select_trees(r, &baseline, "C:\\Windows")
    }
    #[test] fn selects_root_and_windowless_child_together() {
        let s = choose(&fixture()); assert_eq!(s.groups.len(), 1);
        assert_eq!(s.groups[0].members.iter().map(|m| m.pid).collect::<Vec<_>>(), [2, 3]);
    }
    #[test] fn selects_hidden_workspace_and_exited_launcher_gpu_trees() {
        let mut r = vec![rec(1, 0, "explorer.exe", true), rec(10, 999, "firefox.exe", false), rec(11, 10, "firefox.exe", false)];
        r[1].gpu_active = true;
        r[2].facts.age_seconds = Some(25);
        let s = choose(&r);
        assert_eq!(s.groups.len(), 1);
        assert!(s.groups[0].gpu_active);
        assert_eq!(s.groups[0].members.iter().map(|m| m.pid).collect::<Vec<_>>(), [10, 11]);
    }
    #[test] fn protected_child_prevents_pausing_the_ancestor() {
        let mut r = fixture(); r.push(rec(4, 2, "Pearl Wallet.exe", true));
        assert!(choose(&r).groups.is_empty());
    }
    #[test] fn new_young_or_unknown_child_rejects_entire_app() {
        let mut r = fixture(); r[2].facts.age_seconds = Some(2); assert!(choose(&r).groups.is_empty());
        r[2].facts.age_seconds = Some(120); r[2].facts.same_interactive_user = None; assert!(choose(&r).groups.is_empty());
        r[2].facts.same_interactive_user = Some(true); r[2].has_window = None; assert!(choose(&r).groups.is_empty());
        r[2].has_window = Some(false); let baseline = [r[0].identity.clone().unwrap(), r[1].identity.clone().unwrap()].into_iter().collect();
        assert!(select_trees(&r, &baseline, "C:\\Windows").groups.is_empty());
    }
    #[test] fn young_root_app_is_rejected() {
        let mut r = fixture(); r[1].facts.age_seconds = Some(45);
        assert!(choose(&r).groups.is_empty());
    }
    #[test] fn unresponsive_nested_window_and_system_child_reject_tree() {
        let mut r = fixture(); r[2].has_window = Some(true); r[2].facts.ready = Some(false); assert!(choose(&r).groups.is_empty());
        r[2].has_window = Some(false); r[2].facts.executable = Some("C:\\Windows\\system32\\helper.exe".into()); assert!(choose(&r).groups.is_empty());
    }
    #[test] fn reused_or_missing_parent_metadata_is_excluded() {
        let mut r = fixture(); r[0].identity.as_mut().unwrap().start_ticks = 100; assert!(choose(&r).groups.is_empty());
        let mut r = fixture(); r[1].facts.parent_pid = None; assert!(choose(&r).groups.is_empty());
    }
}
