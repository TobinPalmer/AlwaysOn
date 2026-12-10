// Only one swiped-open row at a time in the saved-places list (opening one closes the others). Copy of files/swipe.svelte.ts.
export const swipe = $state<{ open: string | null }>({ open: null });
