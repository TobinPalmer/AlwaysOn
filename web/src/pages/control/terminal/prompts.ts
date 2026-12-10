// Detect when a running command is waiting for input (sudo password, [Y/n], PowerShell choice
// prompts, Read-Host, "press Enter") so the Terminal can offer quick-reply chips or a masked field.

export interface Reply {
  label: string;
  /** what gets written to stdin (a newline is appended by the agent) */
  value: string;
  primary?: boolean;
  tone?: 'bad';
}
export interface Prompt {
  kind: 'password' | 'confirm' | 'choice' | 'text' | 'enter';
  /** short human label for the field / chips */
  label: string;
  replies: Reply[];
  secret: boolean;
}

const PS_CHOICE = /\[Y\] Yes\s+\[A\] Yes to All\s+\[N\] No\s+\[L\] No to All/i;

/** `tail` = the last few plain-text output lines (newest last). */
export function detectPrompt(tail: string[], command: string): Prompt | null {
  const lines = tail.map((l) => l.trimEnd()).filter((l) => l.trim());
  const last = lines[lines.length - 1];
  if (!last) return null;
  if (/(^\[sudo\] password for \S+:|password( for [^:]+)?:|passphrase[^:]*:|enter pin:)\s*$/i.test(last))
    return { kind: 'password', label: /^\[sudo\]/i.test(last) ? 'sudo password' : 'Password', replies: [], secret: true };
  if (PS_CHOICE.test(last)) {
    const def = /\(default is "([YANL])"\)/i.exec(last)?.[1]?.toUpperCase() ?? 'Y';
    return {
      kind: 'choice',
      label: 'Confirm',
      secret: false,
      replies: [
        { label: 'Yes', value: 'Y', primary: def === 'Y' },
        { label: 'Yes to All', value: 'A', primary: def === 'A' },
        { label: 'No', value: 'N', primary: def === 'N' },
        { label: 'No to All', value: 'L', primary: def === 'L' },
      ],
    };
  }
  const yn = /[[(]\s*(y|yes)\s*\/\s*(n|no)\s*[\])]|\(yes\/no(\/\[fingerprint\])?\)/i.exec(last);
  if (yn) {
    const words = /yes\/no/i.test(yn[0]);
    const defNo = /[[(]\s*y\s*\/\s*N\s*[\])]/.test(yn[0]);
    const defYes = /[[(]\s*Y\s*\/\s*n\s*[\])]/.test(yn[0]);
    return {
      kind: 'confirm',
      label: defYes ? 'Default: Yes' : defNo ? 'Default: No' : 'Confirm',
      secret: false,
      replies: [
        { label: 'Yes', value: words ? 'yes' : 'y', primary: !defNo },
        { label: 'No', value: words ? 'no' : 'n', primary: defNo },
      ],
    };
  }
  if (/press (any key|enter|return)|hit enter|\[enter\]/i.test(last)) return { kind: 'enter', label: 'Waiting for Enter', secret: false, replies: [{ label: 'Press Enter', value: '', primary: true }] };
  if (/\bRead-Host\b/i.test(command) && /[:?]\s*$/.test(last)) {
    const secret = /-AsSecureString|-MaskInput/i.test(command);
    return { kind: secret ? 'password' : 'text', label: last.replace(/[:?]\s*$/, '').trim().slice(0, 60) || 'Input', replies: [], secret };
  }
  return null;
}
