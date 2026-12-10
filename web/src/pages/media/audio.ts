// Shared audio-device naming helpers for the media area (Media, AirPods, Talkback).

/** "Speakers (Realtek(R) Audio)" → "Speakers" */
export const shortName = (name: string) => name.replace(/\s*\((?:[^()]|\([^)]*\))*\)\s*$/, '').trim() || name;

/** "Speakers (Realtek(R) Audio)" → "Realtek Audio" */
export const deviceDetail = (name: string) => name.match(/\(((?:[^()]|\([^)]*\))*)\)\s*$/)?.[1]?.replace(/\(R\)/g, '') ?? undefined;
