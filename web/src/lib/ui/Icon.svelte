<script lang="ts">
  import { icons, type IconName } from './icons';

  interface Props {
    name: IconName;
    size?: number;
    /** stroke width in px at 24px; scaled so the visual weight stays ~1.75 */
    stroke?: number;
    label?: string;
    class?: string;
    style?: string;
  }
  let { name, size = 22, stroke = 1.75, label, class: cls = '', style = '' }: Props = $props();
</script>

<svg
  class="icon {cls}"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
  {style}
>
  {@html icons[name] ?? ''}
</svg>

<style>
  .icon {
    display: block;
    flex-shrink: 0;
    overflow: visible;
  }
</style>
