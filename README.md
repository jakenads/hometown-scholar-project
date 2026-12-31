# Hometown Scholars Project site

Pushing to `main` deploys to Cloudflare. Pages are static; `src/worker.js` runs the tutor area (`/tutors/`).

- Lessons: `tutors/lessons.js`
- Setup email wording: `tutors/invite-email.js`
- One-click email: verify the domain at resend.com, then add its API key in Cloudflare as a **Secret** named `RESEND_API_KEY`. Without it, admins get a Gmail draft instead.
