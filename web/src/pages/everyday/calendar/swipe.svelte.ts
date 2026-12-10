// Only one swiped-open row at a time across the agenda (opening one closes the others).
export const swipe = $state<{ open: string | null }>({ open: null });
