# Meedle — Campus & Tutoring Meeting Portal

A full-stack appointment-booking web application built for **SOEN 287 (Web Programming)** using Node.js, Express, `express-session`, `bcrypt`, and JSON file persistence.

## Team & Access
- **Developer:** Mohamad-Amine Kouteich (`40282303`)
- **Tutor / Grading Access:** Saebyeok Chu (`c_saebye@live.concordia.ca`)

## Tech Stack
- **Backend:** Node.js, Express (`express-session`, `dotenv`)
- **Authentication:** `bcrypt` password hashing + 6-digit email verification code flow + `httpOnly` session cookies
- **Frontend:** Semantic HTML5, responsive CSS3, vanilla client-side JavaScript (`Fetch` API)
- **Persistence:** Atomic JSON file storage in `data/` (`users.json`, `schedules.json`, `bookings.json`)

## Features
- **Public Landing & Quick Book (`/`, `/book`):** Browse teachers/tutors, pick a date, load available time slots dynamically, and book appointments without requiring login.
- **Role-Based Authentication (`/login`, `/student-login`):** Registration and sign-in for teachers/tutors and students using hashed passwords and 6-digit verification codes.
- **Teacher / Tutor Dashboard (`/dashboard`):** View incoming bookings, accept or cancel/uncancel meetings, delete bookings, copy a direct booking link (`/book?ownerId=...`), and configure slot duration, weekly hours, and blocked dates.
- **Student Dashboard (`/student-dashboard`):** Book open slots while signed in, view personal scheduled meetings, and see cancellation notices.
- **Conflict & Input Protection:** Server-side validation, overlapping time-interval checks returning HTTP `409` on conflicts, `httpOnly` session cookies, rate limiting, and security headers.

## Setup & Run Instructions
1. **Install dependencies:**
   ```bash
   npm install