// The email tutors get with their setup link. Used by the site and by src/worker.js.
export const subject = 'Your Hometown Scholars tutor account';
export const text = (name, link, site, from) => `Hi ${name},

Your Hometown Scholars tutor account is ready. Use this link to choose a password:

${link}

It works once and expires in 7 days. After that, log in at ${site}/tutors/ to add your student and record how each lesson goes.

Thank you for tutoring!
${from}`;
