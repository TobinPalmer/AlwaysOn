// Only one swiped-open row at a time across the Files list (opening one closes the others).
export const swipe = $state<{ open: string | null }>({ open: null });
