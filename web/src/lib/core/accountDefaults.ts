import defaults from './account-defaults.json';

export type AccountDefaults = typeof defaults;
export { defaults };
export const callingCodes = ['+1', '+33', '+44', '+49', '+52', '+61', '+81', '+91'];

export function insomniaBirthday(profile: AccountDefaults) {
  if (profile.use_birthday) return profile.birthday;
  const day = new Date();
  day.setDate(day.getDate() + profile.birthday_days);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
}
