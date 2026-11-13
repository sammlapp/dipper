/** The reviewer's user id: recorded as the provenance of every annotation they save. */
const USER_ID_KEY = 'dipper_user_id';

export function getUserId() {
  try {
    return localStorage.getItem(USER_ID_KEY) || '';
  } catch {
    return '';
  }
}

export function setUserId(value) {
  try {
    localStorage.setItem(USER_ID_KEY, value.trim());
  } catch {
    // storage unavailable: the id must be re-entered next session
  }
}
