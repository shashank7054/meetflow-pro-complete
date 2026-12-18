import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import rateLimit from 'express-rate-limit'
import crypto from 'node:crypto'
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk'
import nodemailer from 'nodemailer'
import { User, Meeting, OtpVerification } from './models.js'
import { requireAuth, signToken } from './auth.js'

const app = express()
const port = process.env.PORT || 4000
let liveKitVerified = false
app.disable('x-powered-by')
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1)
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: false
}))

function getLiveKitStatus() {
  const url = process.env.LIVEKIT_URL || ''
  const apiKey = process.env.LIVEKIT_API_KEY || ''
  const apiSecret = process.env.LIVEKIT_API_SECRET || ''
  const validUrl = /^wss?:\/\//i.test(url)
  const missing = [
    !url || /YOUR|CHANGE|PLACEHOLDER/i.test(url) ? 'LIVEKIT_URL' : null,
    !apiKey || /YOUR|CHANGE|PLACEHOLDER/i.test(apiKey) ? 'LIVEKIT_API_KEY' : null,
    !apiSecret || /YOUR|CHANGE|PLACEHOLDER/i.test(apiSecret) ? 'LIVEKIT_API_SECRET' : null
  ].filter((value, index, values) => value && values.indexOf(value) === index)
  return {
    configured: Boolean(url && apiKey && apiSecret && validUrl && missing.length === 0),
    missing
  }
}

const configuredOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean)
  .concat('https://meetflow-pro-complete.vercel.app')
  .filter((origin, index, origins) => origins.indexOf(origin) === index)

app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true)
    if (configuredOrigins.includes(origin)) return callback(null, true)
    if (process.env.NODE_ENV !== 'production') {
      try {
        const url = new URL(origin)
        if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return callback(null, true)
      } catch {}
    }
    callback(new Error('Origin not allowed'))
  }
}))
app.use(express.json({ limit: '150kb' }))
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication requests. Try again later.' }
})


function hashOtp(otp) {
  return crypto.createHash('sha256').update(otp).digest('hex')
}

function isValidProfilePicture(value) {
  return typeof value === 'string' &&
    value.length <= 100000 &&
    /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(value)
}

function getEmailTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_PORT || !process.env.SMTP_USER ||
      !process.env.SMTP_PASS || !process.env.SMTP_FROM) {
    return null
  }
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  })
}

async function sendEmail({ to, subject, text, html }) {
  if (process.env.RESEND_API_KEY) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM || 'MeetFlow Pro <onboarding@resend.dev>',
        to,
        subject,
        text,
        html
      })
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Resend request failed with status ${response.status}.`)
    }
    return data
  }

  const transport = getEmailTransport()
  if (!transport) throw new Error('Email delivery is not configured.')
  return transport.sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject,
    text,
    html
  })
}

app.get('/api/health', (_req, res) => {
  const databaseConnected = mongoose.connection.readyState === 1
  const liveKit = getLiveKitStatus()
  res.status(databaseConnected ? 200 : 503).json({
    ok: databaseConnected,
    service: 'meetflow-pro-api',
    database: databaseConnected ? 'connected' : 'disconnected',
    liveKitConfigured: liveKit.configured && liveKitVerified,
    emailConfigured: Boolean(process.env.RESEND_API_KEY || getEmailTransport())
  })
})

app.post('/api/auth/guest', async (req, res) => {
  try {
    const guestId = crypto.randomBytes(12).toString('hex')
    const guest = await User.create({
      name: 'Guest',
      email: `guest-${guestId}@local.meetflow`,
      passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12)
    })
    return res.status(201).json({
      token: signToken(guest),
      user: { id: guest._id, name: guest.name, email: guest.email, profilePicture: guest.profilePicture }
    })
  } catch (error) {
    console.error('Guest session error:', error)
    return res.status(500).json({ error: 'Could not start a guest session.' })
  }
})

app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim()
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Name must be between 2 and 60 characters.' })
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: 'Enter a valid email address.' })
    if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Password must be at least 8 characters.' })
    if (await User.findOne({ email })) return res.status(409).json({ error: 'An account with this email already exists.' })
    const passwordHash = await bcrypt.hash(password, 12)
    const user = await User.create({ name, email, passwordHash })
    return res.status(201).json({ token: signToken(user), user: { id: user._id, name: user.name, email: user.email, profilePicture: user.profilePicture } })
  } catch (error) {
    console.error('Registration error:', error)
    return res.status(500).json({ error: 'Could not create your account.' })
  }
})

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    const user = await User.findOne({ email })
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) return res.status(401).json({ error: 'Incorrect email or password.' })
    return res.json({ token: signToken(user), user: { id: user._id, name: user.name, email: user.email, profilePicture: user.profilePicture } })
  } catch (error) {
    console.error('Login error:', error)
    return res.status(500).json({ error: 'Could not log in.' })
  }
})

app.post('/api/auth/forgot-password', authLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase()
  const genericMessage = 'If an account exists for that email, password reset instructions have been sent.'

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email address.' })
  }

  try {
    const user = await User.findOne({ email }).select('+passwordResetTokenHash +passwordResetExpiresAt')
    if (user) {
      if (!process.env.RESEND_API_KEY && !getEmailTransport()) {
        return res.status(503).json({ error: 'Password reset email is not configured on the server.' })
      }

      const token = crypto.randomBytes(32).toString('base64url')
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
      user.passwordResetTokenHash = tokenHash
      user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000)
      await user.save()

      const frontendOrigin = process.env.FRONTEND_ORIGIN || process.env.CLIENT_ORIGIN || 'http://localhost:5173'
      const resetUrl = `${frontendOrigin.replace(/\/$/, '')}/?resetToken=${encodeURIComponent(token)}`
      await sendEmail({
        to: user.email,
        subject: 'Reset your MeetFlow Pro password',
        text: `Use this link to reset your password. It expires in 30 minutes:\n\n${resetUrl}`,
        html: `<p>Use this link to reset your password. It expires in 30 minutes:</p><p><a href="${resetUrl}">Reset password</a></p>`
      })
    }

    return res.json({ message: genericMessage })
  } catch (error) {
    console.error('Password reset request error:', error)
    return res.status(500).json({ error: 'Could not process the password reset request.' })
  }
})

app.post('/api/auth/reset-password', authLimiter, async (req, res) => {
  try {
    const token = String(req.body?.token || '')
    const password = String(req.body?.password || '')
    if (!token || token.length > 200) return res.status(400).json({ error: 'The password reset link is invalid.' })
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' })
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    const user = await User.findOne({
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: { $gt: new Date() }
    }).select('+passwordResetTokenHash +passwordResetExpiresAt')
    if (!user) return res.status(400).json({ error: 'The password reset link is invalid or has expired.' })

    user.passwordHash = await bcrypt.hash(password, 12)
    user.passwordResetTokenHash = undefined
    user.passwordResetExpiresAt = undefined
    await user.save()
    return res.json({ message: 'Your password has been reset. You can now log in.' })
  } catch (error) {
    console.error('Password reset error:', error)
    return res.status(500).json({ error: 'Could not reset your password.' })
  }
})

app.post('/api/auth/send-otp', authLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email address.' })
  }

  try {
    if (!process.env.RESEND_API_KEY && !getEmailTransport()) {
      return res.status(503).json({ error: 'Email verification is not configured on the server.' })
    }

    const otp = String(crypto.randomInt(100000, 1000000))
    await OtpVerification.findOneAndUpdate(
      { email },
      {
        otpHash: hashOtp(otp),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        attempts: 0
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )

    await sendEmail({
      to: email,
      subject: 'Your MeetFlow Pro sign-in code',
      text: `Your MeetFlow Pro verification code is ${otp}. It expires in 10 minutes.`,
      html: `<p>Your MeetFlow Pro verification code is:</p><h2 style="letter-spacing:4px">${otp}</h2><p>This code expires in 10 minutes.</p>`
    })
    return res.json({ message: 'A verification code was sent to your email.' })
  } catch (error) {
    console.error('OTP request error:', error)
    return res.status(500).json({ error: 'Could not send the verification code.' })
  }
})

app.post('/api/auth/verify-otp', authLimiter, async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase()
    const otp = String(req.body?.otp || '').trim()
    const name = String(req.body?.name || '').trim()
    const profilePicture = String(req.body?.profilePicture || '')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Enter a valid email address.' })
    }
    if (!/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit verification code.' })
    if (profilePicture && !isValidProfilePicture(profilePicture)) {
      return res.status(400).json({ error: 'The profile picture is invalid.' })
    }

    const verification = await OtpVerification.findOne({ email })
    if (!verification || verification.expiresAt <= new Date()) {
      return res.status(400).json({ error: 'The verification code is invalid or has expired.' })
    }
    if (verification.attempts >= 5) {
      return res.status(429).json({ error: 'Too many attempts. Request a new verification code.' })
    }

    verification.attempts += 1
    if (verification.otpHash !== hashOtp(otp)) {
      await verification.save()
      return res.status(400).json({ error: 'The verification code is incorrect.' })
    }

    let user = await User.findOne({ email })
    if (!user) {
      if (name.length < 2 || name.length > 60) {
        return res.status(400).json({ error: 'Enter your name to create your account.' })
      }
      user = await User.create({
        name,
        email,
        passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12),
        profilePicture
      })
    } else if (profilePicture) {
      user.profilePicture = profilePicture
      await user.save()
    }

    await OtpVerification.deleteOne({ email })
    return res.json({
      token: signToken(user),
      user: { id: user._id, name: user.name, email: user.email, profilePicture: user.profilePicture }
    })
  } catch (error) {
    console.error('OTP verification error:', error)
    return res.status(500).json({ error: 'Could not verify the code.' })
  }
})

app.patch('/api/auth/profile-picture', requireAuth, async (req, res) => {
  const profilePicture = String(req.body?.profilePicture || '')
  if (!isValidProfilePicture(profilePicture)) {
    return res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP image.' })
  }
  try {
    const user = await User.findById(req.user.sub)
    if (!user) return res.status(401).json({ error: 'Account not found.' })
    user.profilePicture = profilePicture
    await user.save()
    return res.json({ profilePicture })
  } catch (error) {
    console.error('Profile picture update error:', error)
    return res.status(500).json({ error: 'Could not update your profile picture.' })
  }
})

app.get('/api/auth/me', requireAuth, async (req, res) => {
  const user = await User.findById(req.user.sub).select('name email profilePicture')
  if (!user) return res.status(401).json({ error: 'Account not found.' })
  res.json({ user: { id: user._id, name: user.name, email: user.email, profilePicture: user.profilePicture } })
})

app.get('/api/meetings', requireAuth, async (req, res) => {
  const meetings = await Meeting.find({ host: req.user.sub }).sort({ updatedAt: -1 }).limit(30).lean()
  res.json({ meetings })
})

app.post('/api/meetings', requireAuth, async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim().slice(0, 100)
    if (title.length < 1 || title.length > 100) return res.status(400).json({ error: 'Meeting title must be between 1 and 100 characters.' })
    const roomName = `mf-${crypto.randomBytes(12).toString('base64url')}`
    const meeting = await Meeting.create({
      roomName,
      title,
      host: req.user.sub,
      participants: [req.user.sub],
      status: 'created'
    })
    res.status(201).json({ meeting })
  } catch (error) {
    console.error('Create meeting error:', error)
    res.status(500).json({ error: 'Could not create the meeting.' })
  }
})

app.post('/api/meetings/join', requireAuth, async (req, res) => {
  try {
    const roomName = String(req.body?.roomName || '').trim()
    if (!/^[a-zA-Z0-9_-]{3,100}$/.test(roomName)) return res.status(400).json({ error: 'Enter a valid meeting code.' })
    const meeting = await Meeting.findOneAndUpdate(
      { roomName },
      {
        $set: { status: 'joined', lastJoinedAt: new Date() },
        $addToSet: { participants: req.user.sub }
      },
      { returnDocument: 'after' }
    )
    if (!meeting) return res.status(404).json({ error: 'Meeting not found. Check the meeting code.' })
    res.json({ meeting })
  } catch (error) {
    console.error('Join meeting error:', error)
    res.status(500).json({ error: 'Could not join the meeting.' })
  }
})

app.post('/api/meetings/token', requireAuth, async (req, res) => {
  try {
    const roomName = String(req.body?.roomName || '').trim()
    const meeting = await Meeting.findOne({ roomName })
    if (!meeting) return res.status(404).json({ error: 'Meeting not found.' })
    const canJoin = meeting.host.toString() === req.user.sub ||
      meeting.participants.some(participant => participant.toString() === req.user.sub)
    if (!canJoin) return res.status(403).json({ error: 'You do not have access to this meeting.' })
    const liveKit = getLiveKitStatus()
    if (!liveKit.configured) {
      return res.status(503).json({
        error: `LiveKit is not configured. Replace placeholders in server/.env: ${liveKit.missing.join(', ')}`
      })
    }
    if (!liveKitVerified) {
      return res.status(503).json({
        error: 'LiveKit credentials are invalid. Verify the API key and API secret belong to the configured LiveKit project.'
      })
    }
    const user = await User.findById(req.user.sub).select('name')
    if (!user) return res.status(401).json({ error: 'Account not found.' })
    const identity = `u-${user._id.toString()}-${Math.random().toString(36).slice(2, 7)}`
    const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
      identity, name: user.name, ttl: '2h'
    })
    token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true, canPublishData: true })
    res.json({ token: await token.toJwt(), serverUrl: process.env.LIVEKIT_URL, participantName: user.name })
  } catch (error) {
    console.error('Token error:', error)
    res.status(500).json({ error: 'Could not create a meeting access token.' })
  }
})

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' })
})

app.use((error, _req, res, _next) => {
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ error: 'Invalid JSON request body.' })
  }
  if (error?.message === 'Origin not allowed') {
    return res.status(403).json({ error: 'Origin not allowed.' })
  }
  console.error('Unhandled API error:', error)
  return res.status(500).json({ error: 'An unexpected server error occurred.' })
})

async function start() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 24) {
    throw new Error('Set JWT_SECRET to a random secret of at least 24 characters in server/.env')
  }
  if (/CHANGE|PLACEHOLDER|YOUR/i.test(process.env.JWT_SECRET)) {
    throw new Error('JWT_SECRET contains a placeholder. Set a strong random secret.')
  }
  if (!process.env.MONGODB_URI) throw new Error('MongoDB is not configured: set MONGODB_URI in server/.env')
  if (process.env.NODE_ENV === 'production' && !process.env.CLIENT_ORIGIN) {
    throw new Error('CLIENT_ORIGIN is required in production. Set it to the exact frontend HTTPS URL.')
  }
  if (process.env.NODE_ENV === 'production') {
    const origins = configuredOrigins.filter(Boolean)
    const invalidOrigins = origins.filter(origin => {
      try {
        const url = new URL(origin)
        return url.protocol !== 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      } catch {
        return true
      }
    })
    if (!origins.length || invalidOrigins.length) {
      throw new Error('CLIENT_ORIGIN must contain only exact HTTPS frontend origins in production.')
    }
  }
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000
    })
    console.log('Connected to MongoDB')
  } catch (error) {
    throw new Error(`MongoDB connection failed. Check MONGODB_URI and that MongoDB is running: ${error.message}`)
  }

  const liveKit = getLiveKitStatus()
  if (!liveKit.configured) {
    console.warn(`LiveKit is not configured. Replace placeholders in server/.env: ${liveKit.missing.join(', ')}`)
  } else {
    try {
      const roomService = new RoomServiceClient(process.env.LIVEKIT_URL, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET)
      await roomService.listRooms()
      liveKitVerified = true
      console.log('LiveKit configuration verified')
    } catch (error) {
      liveKitVerified = false
      console.error(`LiveKit credentials could not be verified: ${error.message || 'invalid credentials'}`)
    }
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`MeetFlow Pro API listening on port ${port}`)
  })

  const shutdown = () => {
    server.close(async () => {
      await mongoose.disconnect()
      process.exit(0)
    })
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
start().catch(error => { console.error(error); process.exit(1) })
