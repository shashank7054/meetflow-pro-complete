import mongoose from 'mongoose'

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 60 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  profilePicture: { type: String, default: '' },
  passwordResetTokenHash: { type: String, select: false },
  passwordResetExpiresAt: { type: Date, select: false }
}, { timestamps: true })

const meetingSchema = new mongoose.Schema({
  roomName: { type: String, required: true, unique: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 100 },
  host: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  status: { type: String, enum: ['created', 'joined'], default: 'created' },
  lastJoinedAt: { type: Date, default: Date.now }
}, { timestamps: true })

export const User = mongoose.model('User', userSchema)
export const Meeting = mongoose.model('Meeting', meetingSchema)

const otpVerificationSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  otpHash: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  attempts: { type: Number, default: 0 }
}, { timestamps: true })

export const OtpVerification = mongoose.model('OtpVerification', otpVerificationSchema)
