# MeetFlow Pro — Full-stack video conferencing MVP

A full-stack meeting application starter:
- React + Vite frontend
- Express REST API
- MongoDB persistence for accounts and meeting history
- JWT authentication with bcrypt password hashing
- LiveKit SFU for real-time audio/video and screen sharing
- LiveKit reliable data messages for in-room chat

## Requirements
- Node.js 18+
- MongoDB local instance or MongoDB Atlas database
- LiveKit Cloud project or self-hosted LiveKit server

## Setup

### 1. Install packages
Run in the project root:

```bash
npm install
```

### 2. Configure the backend
Copy `server/.env.example` to `server/.env` and fill in real values:

```env
PORT=4000
CLIENT_ORIGIN=http://localhost:5173
MONGODB_URI=mongodb://127.0.0.1:27017/meetflow
JWT_SECRET=replace-with-a-long-random-secret
LIVEKIT_URL=wss://YOUR-PROJECT.livekit.cloud
LIVEKIT_API_KEY=your_livekit_api_key
LIVEKIT_API_SECRET=your_livekit_api_secret
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your_smtp_username
SMTP_PASS=your_smtp_password
SMTP_FROM=MeetFlow Pro <noreply@example.com>
RESEND_API_KEY=re_your_resend_api_key
RESEND_FROM=MeetFlow Pro <onboarding@resend.dev>
FRONTEND_ORIGIN=http://localhost:5173
```

Never put `LIVEKIT_API_SECRET` or `JWT_SECRET` in the client `.env` or commit `.env` to Git.

### 3. Configure the frontend
Copy `client/.env.example` to `client/.env`:

```env
VITE_API_URL=http://localhost:4000
VITE_PUBLIC_APP_URL=http://localhost:5173
```

Set `VITE_PUBLIC_APP_URL` to the public frontend URL when deploying. Invite links use this URL so guests can open the meeting from another device.

### 4. Run
```bash
npm run dev
```

Open http://localhost:5173.

Register an account, then create a meeting or join an existing room. Open a second browser or device and use the same room name to test multi-participant calls.

### Vercel and Render deployment

The Vercel frontend uses the Render API URL configured as `VITE_API_URL`.
The Render backend must allow the exact Vercel frontend origin through `CLIENT_ORIGIN`.
This repository includes `https://meetflow-pro-complete.vercel.app` in the backend's allowed origins.
For email verification, set `RESEND_API_KEY` on Render. `RESEND_FROM` may use
`onboarding@resend.dev` for the Resend account email while testing.

## What is implemented
- Register, login, logout (JWT stored in browser localStorage)
- Password hashing with bcrypt
- Auth-protected API routes
- Create meeting, join by room code, meeting history
- LiveKit access tokens generated only on the backend
- Camera, microphone, participant tiles, screen share, in-room chat
- Responsive dashboard and meeting interface
- Health-check endpoint

## External setup still required
This project cannot make real internet video calls without your own reachable LiveKit server / LiveKit Cloud credentials. MongoDB must also be running and reachable. The code does not include paid service accounts or cloud credentials.

## Production hardening checklist
Before public production use, add email verification/password reset, refresh-token rotation or secure cookie sessions, rate limiting, CSRF protections if using cookies, stronger validation, meeting access controls/invitations, abuse reporting, audit logs, monitoring, HTTPS, backups, and deployment configuration. The current app is a functional MVP starter, not a certified production service.

## Troubleshooting
- `MongoDB connection failed`: check `MONGODB_URI` and ensure MongoDB is running.
- `LiveKit is not configured`: fill all three `LIVEKIT_*` values in `server/.env`.
- Camera/microphone blocked: allow permissions and use localhost or HTTPS.
- Two people cannot see each other: ensure both clients use the same LiveKit project and room name.
