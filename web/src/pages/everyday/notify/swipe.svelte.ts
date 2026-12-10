// Which Send to PC row has its swipe actions showing — opening one closes the others.
export const swipeOpen = $state({ id: null as string | null });

export interface SwipeAction {
  label: string;
  icon: import('$lib/ui/icons').IconName;
  /** CSS colour of the action's background */
  tone: string;
  run: () => void;
}
