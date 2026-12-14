/**
 * Students sign in with their school code, admission number and a password
 * the school hands them; they have no email. Their account carries a
 * placeholder address on a reserved domain that can never receive mail
 * (RFC 2606 `.invalid`), so the email sign-in, password reset and all mail
 * sending skip it.
 */
export const STUDENT_EMAIL_DOMAIN = 'students.gridlearnia.invalid';

export const studentEmail = (studentId: string) => `${studentId}@${STUDENT_EMAIL_DOMAIN}`;

export const isStudentEmail = (email: string) =>
  email.toLowerCase().endsWith(`@${STUDENT_EMAIL_DOMAIN}`);

/** Any address on a reserved domain that cannot receive mail. */
export const isUndeliverable = (email: string) => /\.invalid$/i.test(email.trim());
