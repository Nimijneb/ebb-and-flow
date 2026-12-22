/**
 * Rules for passwords people choose (new accounts, changes, resets). Sign-in
 * itself still accepts any existing password so nobody is locked out.
 */
const COMMON = new Set(
  [
    "password", "password1", "password12", "password123", "password1234",
    "passw0rd", "p@ssw0rd", "p@ssword", "12345678", "123456789", "1234567890",
    "123123123", "87654321", "11111111", "00000000", "12341234", "qwertyui",
    "qwerty123", "qwertyuiop", "1q2w3e4r", "1qaz2wsx", "zaq12wsx", "asdfghjk",
    "iloveyou", "letmein1", "welcome1", "welcome123", "sunshine", "princess",
    "football", "baseball", "superman", "trustno1", "abc12345", "abcd1234",
    "admin123", "administrator", "changeme", "changeme1", "monkey123",
    "dragon123", "master123", "starwars", "whatever", "computer", "internet",
    "budget123", "envelope", "envelopes", "ebbandflow", "household",
  ]
);

/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(password: string, username?: string): string | null {
  const p = password.toLowerCase();
  if (COMMON.has(p)) return "That password is too common. Choose a longer, less predictable one.";
  if (/^(.)\1+$/.test(password)) return "Choose a password that isn't one repeated character.";
  if (username && p.includes(username.toLowerCase()) && username.length >= 3) {
    return "Choose a password that doesn't contain the username.";
  }
  return null;
}
