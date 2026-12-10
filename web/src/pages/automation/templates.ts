// Templates gallery for automations + a look-guesser (icon/colour) for AI-made shortcuts.
// The three hero templates live here so the gallery is useful even before the PC answers;
// server templates (GET /automations/templates) are merged in, de-duplicated by name.

import type { ActionStep, Automation, AutomationInput } from '$lib/types/extras';
import type { IconName } from '$lib/ui/icons';
import { PATH } from './triggers';
import { PALETTE } from './catalog';

export interface TemplateCard {
  id: string;
  title: string;
  blurb: string;
  icon: IconName;
  /** palette key for the card's chip */
  color: (typeof PALETTE)[number]['key'];
  input: AutomationInput;
}

export const LOCAL_TEMPLATES: TemplateCard[] = [
  {
    id: 'pause-mining-gaming',
    title: 'Pause mining when I game',
    blurb: 'Frees the GPU as soon as Steam opens and switches to Turbo.',
    icon: 'bolt',
    color: 'green',
    input: {
      name: 'Pause mining when I game',
      template: 'pause-mining-gaming',
      trigger: { type: 'metric', path: PATH.windows, op: 'contains', value: 'steam', for_s: 0 },
      conditions: [{ type: 'metric', path: PATH.miner, op: '==', value: 'mining' }],
      actions: [{ action: 'miner.pause' }, { action: 'perf.set_mode', args: { mode: 'turbo' } }],
      cooldown_s: 300,
      notify: false,
    },
  },
  {
    id: 'quiet-night',
    title: 'Quiet fans at night',
    blurb: 'Silent mode and a dimmer screen from 11 PM.',
    icon: 'moon',
    color: 'blue',
    input: {
      name: 'Quiet fans at night',
      template: 'quiet-night',
      trigger: { type: 'schedule', time: '23:00', weekdays: [] },
      conditions: [],
      actions: [
        { action: 'perf.set_mode', args: { mode: 'silent' } },
        { action: 'display.set_brightness', args: { value: 0.3 } },
      ],
      cooldown_s: 60,
      notify: false,
    },
  },
  {
    id: 'updates-finished',
    title: 'Notify me when updates finish',
    blurb: 'A ping on your phone when winget is done upgrading.',
    icon: 'download',
    color: 'teal',
    input: {
      name: 'Notify me when updates finish',
      template: 'updates-finished',
      trigger: { type: 'event', topic: 'alert', source: 'packages', contains: 'finished' },
      conditions: [],
      actions: [{ action: 'alert.send', args: { title: 'Updates finished', body: 'Your PC is up to date.', level: 'success' } }],
      cooldown_s: 60,
      notify: false,
    },
  },
];

const LOOK: { re: RegExp; icon: IconName; color: TemplateCard['color'] }[] = [
  { re: /\b(movie|film|cinema)/i, icon: 'screen', color: 'red' },
  { re: /\b(game|gaming|steam|play)/i, icon: 'bolt', color: 'green' },
  { re: /night|sleep|quiet|silent|bed/i, icon: 'moon', color: 'blue' },
  { re: /update|upgrade|package|winget/i, icon: 'download', color: 'teal' },
  { re: /battery|charge|unplug|plug/i, icon: 'battery', color: 'amber' },
  { re: /hot|heat|temp|cool|fan/i, icon: 'thermometer', color: 'red' },
  { re: /idle|away|lock/i, icon: 'lock', color: 'graphite' },
  { re: /vpn|network|wi-?fi|internet/i, icon: 'vpn', color: 'teal' },
  { re: /miner|mining/i, icon: 'miner', color: 'green' },
  { re: /movie|film|watch|cinema|tv/i, icon: 'screen', color: 'red' },
  { re: /music|spotify|song/i, icon: 'music', color: 'pink' },
  { re: /work|focus|meeting|office/i, icon: 'focus', color: 'teal' },
  { re: /morning|wake|coffee|sunrise/i, icon: 'sun', color: 'amber' },
  { re: /leav|bye|out|away/i, icon: 'lock', color: 'amber' },
  { re: /shut|power|restart|done/i, icon: 'power', color: 'graphite' },
];

export function mergeTemplates(server: Automation[] | undefined): TemplateCard[] {
  const out = [...LOCAL_TEMPLATES];
  const names = new Set(out.map((t) => t.title.toLowerCase()));
  const ids = new Set(out.map((t) => t.id));
  for (const a of server ?? []) {
    const id = a.template ?? a.id;
    if (ids.has(id) || names.has(a.name.toLowerCase())) continue;
    const look = LOOK.find((l) => l.re.test(a.name)) ?? { icon: 'automation' as IconName, color: 'graphite' as const };
    out.push({
      id,
      title: a.name,
      blurb: a.description ?? '',
      icon: look.icon,
      color: look.color,
      input: { name: a.name, description: a.description, template: id, trigger: a.trigger, conditions: a.conditions, actions: a.actions, cooldown_s: a.cooldown_s, allow_dangerous: false, notify: a.notify },
    });
  }
  return out;
}

/** Icon + colour for an automation row (by name, then by its first action). */
export function automationLook(name: string, actions: ActionStep[] = []): { icon: IconName; color: TemplateCard['color'] } {
  const byName = LOOK.find((l) => l.re.test(name));
  if (byName) return byName;
  const hay = actions.map((a) => a.action.replace(/[._]/g, ' ')).join(' ');
  return LOOK.find((l) => l.re.test(hay)) ?? { icon: 'automation', color: 'blue' };
}

/** Shortcut tiles store Lucide icon names + a hex colour; pick a fitting one for an AI-made shortcut. */
const SHORTCUT_LUCIDE: Partial<Record<IconName, string>> = {
  bolt: 'gamepad-2', moon: 'moon', download: 'download', battery: 'battery', thermometer: 'thermometer', lock: 'lock', vpn: 'shield',
  miner: 'pickaxe', screen: 'clapperboard', music: 'music', focus: 'target', sun: 'sun', power: 'power',
};
export function guessLook(name: string, actions: ActionStep[] = []): { icon: string; color: string } {
  const l = automationLook(name, actions);
  const sw = PALETTE.find((p) => p.key === l.color) ?? PALETTE[0];
  return { icon: SHORTCUT_LUCIDE[l.icon] ?? (l.icon === 'automation' ? 'zap' : l.icon), color: sw.hex };
}
