import React, { useEffect, useRef, useState } from 'react'
import { LiveKitRoom, RoomAudioRenderer, useTracks, VideoTrack, useLocalParticipant, useRoomContext, useParticipants } from '@livekit/components-react'
import { ConnectionState, Track, RoomEvent, VideoQuality } from 'livekit-client'
import { Video, Mic, MicOff, VideoOff, MonitorUp, PhoneOff, MessageCircle, Copy, Users, Plus, ArrowRight, Clock, X, History, Link as LinkIcon, Camera, Mail, KeyRound, LogOut } from 'lucide-react'

const API = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
const PUBLIC_APP_URL = (import.meta.env.VITE_PUBLIC_APP_URL || '').replace(/\/$/, '')
const getToken = () => localStorage.getItem('meetflow_token') || ''

function readNetworkMetrics(report) {
  let rtt = null
  let jitter = null
  let packetsLost = 0
  let packetsReceived = 0
  let bytesSent = 0
  let bytesReceived = 0
  let timestamp = 0
  let iceState = 'unknown'

  report.forEach(stat => {
    if (stat.type === 'remote-inbound-rtp' && stat.mediaType === 'video') {
      if (typeof stat.roundTripTime === 'number') rtt = stat.roundTripTime * 1000
      if (typeof stat.jitter === 'number') jitter = stat.jitter * 1000
      packetsLost += stat.packetsLost || 0
      packetsReceived += stat.packetsReceived || 0
    } else if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
      jitter = (stat.jitter || 0) * 1000
      packetsLost += stat.packetsLost || 0
      packetsReceived += stat.packetsReceived || 0
      bytesReceived += stat.bytesReceived || 0
      timestamp = Math.max(timestamp, stat.timestamp || 0)
    } else if (stat.type === 'outbound-rtp' && stat.kind === 'video') {
      bytesSent += stat.bytesSent || 0
      timestamp = Math.max(timestamp, stat.timestamp || 0)
    } else if (stat.type === 'candidate-pair' && stat.nominated) {
      iceState = stat.state || iceState
    }

  })

  return {
    rtt,
    jitter,
    packetLoss: packetsReceived + packetsLost > 0 ? (packetsLost / (packetsReceived + packetsLost)) * 100 : 0,
    bytesSent,
    bytesReceived,
    timestamp,
    iceState
  }
}

function getAdaptiveQuality(metrics) {
  if (metrics.packetLoss > 8 || (metrics.rtt !== null && metrics.rtt > 400) || (metrics.jitter !== null && metrics.jitter > 80)) return 'low'
  if (metrics.packetLoss > 3 || (metrics.rtt !== null && metrics.rtt > 220) || (metrics.jitter !== null && metrics.jitter > 40)) return 'medium'
  return 'high'
}

const QUALITY_RANK = { low: 0, medium: 1, high: 2 }
const QUALITY_UPGRADE_DELAY_MS = 8000
const QUALITY_RESOLUTIONS = {
  high: { width: 1280, height: 720, frameRate: 30 },
  medium: { width: 854, height: 480, frameRate: 24 },
  low: { width: 640, height: 360, frameRate: 15 }
}

async function applyCameraResolution(cameraTrack, quality) {
  const mediaTrack = cameraTrack.mediaStreamTrack
  const resolution = QUALITY_RESOLUTIONS[quality]
  if (!mediaTrack?.applyConstraints) {
    throw new Error('This browser does not support changing camera resolution.')
  }
  await mediaTrack.applyConstraints({
    width: { ideal: resolution.width },
    height: { ideal: resolution.height },
    frameRate: { ideal: resolution.frameRate }
  })
  const settings = mediaTrack.getSettings()
  if (!settings.width || !settings.height) {
    throw new Error('The camera did not accept the requested resolution.')
  }
  return settings
}

async function api(path, options = {}) {
  if (!API) throw new Error('VITE_API_URL is not configured.')
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...(options.headers || {}) }
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Request failed.')
  return data
}

function resizeProfilePicture(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Choose a JPG, PNG, or WebP image.'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read the profile picture.'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('Could not open the profile picture.'))
      image.onload = () => {
        const size = 160
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const context = canvas.getContext('2d')
        const scale = Math.max(size / image.width, size / image.height)
        const width = image.width * scale
        const height = image.height * scale
        context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height)
        resolve(canvas.toDataURL('image/jpeg', 0.82))
      }
      image.src = reader.result
    }
    reader.readAsDataURL(file)
  })
}

export default function App() {
  const [user, setUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [meetings, setMeetings] = useState([])
  const [title, setTitle] = useState('')
  const [roomCode, setRoomCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [meetingData, setMeetingData] = useState(null)
  const [meetingError, setMeetingError] = useState('')
  const [roomSession, setRoomSession] = useState(0)
  const [signInOpen, setSignInOpen] = useState(false)
  const [authStep, setAuthStep] = useState('email')
  const [authEmail, setAuthEmail] = useState('')
  const [authName, setAuthName] = useState('')
  const [authOtp, setAuthOtp] = useState('')
  const [authError, setAuthError] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const reconnectingRef = useRef(false)
  const authStartRef = useRef(false)
  const inviteRoomRef = useRef('')
  const inviteJoinAttemptedRef = useRef(false)

  useEffect(() => {
    if (authStartRef.current) return
    authStartRef.current = true
    const startGuestSession = async () => {
      try {
        const existingToken = getToken()
        if (existingToken) {
          try {
            const d = await api('/api/auth/me')
            setUser(d.user)
            return
          } catch {
            localStorage.removeItem('meetflow_token')
          }
        }
        const d = await api('/api/auth/guest', { method: 'POST' })
        localStorage.setItem('meetflow_token', d.token)
        setUser(d.user)
      } catch (error) {
        setUser({ name: 'Guest', email: '', profilePicture: '' })
        setMeetingError(error.message)
      } finally {
        setAuthLoading(false)
      }
    }
    startGuestSession()
    api('/api/health').then(d => {
      if (d.liveKitConfigured === false) {
        setMeetingError('LiveKit is not configured. Add LiveKit Cloud credentials in server/.env to create or join real meetings.')
      }
    }).catch(() => {})
  }, [])
  useEffect(() => { if (user) loadMeetings() }, [user])
  useEffect(() => {
    const inviteRoom = new URLSearchParams(location.search).get('room')
    if (inviteRoom) {
      inviteRoomRef.current = inviteRoom
      setRoomCode(inviteRoom)
    }
  }, [])
  useEffect(() => {
    if (authLoading || !user || !inviteRoomRef.current || inviteJoinAttemptedRef.current) return
    inviteJoinAttemptedRef.current = true
    joinRoom(inviteRoomRef.current)
  }, [authLoading, user])

  async function loadMeetings() {
    try { const d = await api('/api/meetings'); setMeetings(d.meetings || []) } catch {}
  }
  async function startMeeting(e) {
    e.preventDefault(); setMeetingError(''); setBusy(true)
    try {
      const d = await api('/api/meetings', { method: 'POST', body: JSON.stringify({ title }) })
      await enterRoom(d.meeting.roomName)
    } catch (err) { setMeetingError(err.message) } finally { setBusy(false) }
  }
  async function joinMeeting(e) {
    e.preventDefault()
    await joinRoom(roomCode.trim())
  }
  async function joinRoom(roomName) {
    setMeetingError('')
    setBusy(true)
    try {
      const d = await api('/api/meetings/join', { method: 'POST', body: JSON.stringify({ roomName }) })
      await enterRoom(d.meeting.roomName)
    } catch (err) { setMeetingError(err.message) } finally { setBusy(false) }
  }
  async function enterRoom(roomName) {
    const d = await api('/api/meetings/token', { method: 'POST', body: JSON.stringify({ roomName }) })
    setMeetingData({ ...d, roomName })
  }
  async function rejoinMeeting(roomName) {
    await joinRoom(roomName)
  }

  async function updateProfilePicture(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setMeetingError('')
    try {
      const profilePicture = await resizeProfilePicture(file)
      const d = await api('/api/auth/profile-picture', {
        method: 'PATCH',
        body: JSON.stringify({ profilePicture })
      })
      setUser(current => ({ ...current, profilePicture: d.profilePicture }))
    } catch (error) {
      setMeetingError(error.message)
    } finally {
      event.target.value = ''
    }
  }

  function openSignIn() {
    setAuthEmail('')
    setAuthName('')
    setAuthOtp('')
    setAuthError('')
    setAuthStep('email')
    setSignInOpen(true)
  }

  async function sendOtp(event) {
    event.preventDefault()
    setAuthError('')
    setAuthBusy(true)
    try {
      await api('/api/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({ email: authEmail })
      })
      setAuthStep('otp')
    } catch (error) {
      setAuthError(error.message)
    } finally {
      setAuthBusy(false)
    }
  }

  async function verifyOtp(event) {
    event.preventDefault()
    setAuthError('')
    setAuthBusy(true)
    try {
      const d = await api('/api/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: authEmail,
          otp: authOtp,
          name: authName,
          profilePicture: user?.profilePicture || ''
        })
      })
      localStorage.setItem('meetflow_token', d.token)
      setUser(d.user)
      setSignInOpen(false)
    } catch (error) {
      setAuthError(error.message)
    } finally {
      setAuthBusy(false)
    }
  }
  function reconnectMeeting() {
    reconnectingRef.current = true
    setRoomSession(current => current + 1)
  }

  async function logout() {
    localStorage.removeItem('meetflow_token')
    setAuthLoading(true)
    setMeetingError('')
    setMeetings([])
    try {
      const d = await api('/api/auth/guest', { method: 'POST' })
      localStorage.setItem('meetflow_token', d.token)
      setUser(d.user)
    } catch (error) {
      setUser({ name: 'Guest', email: '', profilePicture: '' })
      setMeetingError(error.message)
    } finally {
      setAuthLoading(false)
    }
  }

  if (authLoading) return <div className="loading-screen">Loading MeetFlow…</div>
  if (meetingData) return <LiveKitRoom key={roomSession} token={meetingData.token} serverUrl={meetingData.serverUrl} connect video audio onConnected={() => { reconnectingRef.current = false }} onError={(error) => { reconnectingRef.current = false; setMeetingError(error?.message || 'Could not connect to the LiveKit meeting.') }} style={{ height: '100vh' }}><RoomAudioRenderer/><Meeting roomName={meetingData.roomName} onReconnect={reconnectMeeting} onLeave={() => setMeetingData(null)}/></LiveKitRoom>
  return <main className="dashboard">
    <header className="topbar"><div className="brand"><span className="brand-icon"><Video size={20}/></span> MeetFlow</div><div className="user-area"><label className="avatar-picker" title="Change profile picture"><input type="file" accept="image/jpeg,image/png,image/webp" onChange={updateProfilePicture}/>{user.profilePicture?<img src={user.profilePicture} alt="Profile"/>:<span>{user.name?.[0]?.toUpperCase()}</span>}<Camera className="avatar-camera" size={12}/></label><span>{user.name}</span>{!user.email || user.email.startsWith('guest-')?<button type="button" className="sign-in-btn" onClick={openSignIn}>Sign in</button>:<button type="button" className="logout-btn" onClick={logout}><LogOut size={14}/>Log out</button>}</div></header>
    {signInOpen&&<div className="auth-modal-backdrop" onMouseDown={()=>setSignInOpen(false)}><section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="sign-in-title" onMouseDown={e=>e.stopPropagation()}><button type="button" className="modal-close" aria-label="Close sign-in" onClick={()=>setSignInOpen(false)}><X size={18}/></button>{authStep==='email'?<><div className="modal-icon"><Mail size={22}/></div><h2 id="sign-in-title">Sign in with email</h2><p>We will send a one-time verification code to your inbox.</p><form onSubmit={sendOtp}><label>Your name</label><input value={authName} onChange={e=>setAuthName(e.target.value)} maxLength={60} placeholder="How should we call you?" required/><label>Email address</label><input type="email" value={authEmail} onChange={e=>setAuthEmail(e.target.value)} maxLength={254} placeholder="you@example.com" required/><button className="primary-btn" disabled={authBusy}>{authBusy?'Sending…':'Send verification code'}<ArrowRight size={17}/></button></form></>:<><div className="modal-icon"><KeyRound size={22}/></div><h2 id="sign-in-title">Enter verification code</h2><p>Code sent to <b>{authEmail}</b>. It expires in 10 minutes.</p><form onSubmit={verifyOtp}><label>6-digit code</label><input className="otp-input" inputMode="numeric" autoComplete="one-time-code" value={authOtp} onChange={e=>setAuthOtp(e.target.value.replace(/\D/g,'').slice(0,6))} placeholder="000000" required/><button className="primary-btn" disabled={authBusy||authOtp.length!==6}>{authBusy?'Verifying…':'Verify and sign in'}<ArrowRight size={17}/></button></form><button type="button" className="resend-btn" disabled={authBusy} onClick={()=>setAuthStep('email')}>Use a different email</button></>}{authError&&<div className="auth-error" role="alert">{authError}</div>}</section></div>}
    <section className="welcome"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Good to see you, {user.name.split(' ')[0]}.</h1></div><div className="welcome-icon"><Video size={38}/></div></section>
    {meetingError && <div className="meeting-error" role="alert">{meetingError}</div>}
    <section className="action-grid">
      <form className="action-card create-card" onSubmit={startMeeting}><div className="action-icon purple"><Plus size={22}/></div><h2>Start a meeting</h2><p>Create a new room and invite your team.</p><label>Meeting title</label><input value={title} onChange={e=>setTitle(e.target.value)} maxLength={100} placeholder="e.g. Weekly team sync"/><button className="primary-btn" disabled={busy}>Create meeting <ArrowRight size={17}/></button></form>
      <form className="action-card join-card" onSubmit={joinMeeting}><div className="action-icon blue"><LinkIcon size={22}/></div><h2>Join a meeting</h2><p>Have a room code? Enter it to join the conversation.</p><label>Meeting code</label><input value={roomCode} onChange={e=>setRoomCode(e.target.value)} placeholder="Paste meeting code"/><button className="secondary-btn" disabled={busy}>Join room <ArrowRight size={17}/></button></form>
    </section>
    <section className="history-section"><div className="section-title"><div><History size={19}/><h2>Recent meetings</h2></div><button type="button" onClick={loadMeetings}>Refresh</button></div>{meetings.length===0?<div className="no-history">No meetings yet. Create your first meeting above.</div>:<div className="history-list">{meetings.map(m=><div className="history-row" key={m._id}><div className="history-icon"><Video size={18}/></div><div className="history-info"><b>{m.title}</b><small>{m.roomName}</small></div><div className="history-date"><Clock size={13}/>{new Date(m.updatedAt).toLocaleDateString()}</div><button type="button" className="join-small" disabled={busy} onClick={()=>rejoinMeeting(m.roomName)}>Rejoin</button></div>)}</div>}</section>
    <footer>© {new Date().getFullYear()} MeetFlow <span>Make distance feel smaller.</span></footer>
  </main>
}

function Meeting({ roomName, onReconnect, onLeave }) {
  const tracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], { onlySubscribed: false })
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant()
  const room = useRoomContext()
  const participants = useParticipants()
  const [chatOpen, setChatOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [messages, setMessages] = useState([])
  const [copied, setCopied] = useState(false)
  const [meetingActionError, setMeetingActionError] = useState('')
  const [networkOpen, setNetworkOpen] = useState(false)
  const [connectionState, setConnectionState] = useState(room.state)
  const [networkMetrics, setNetworkMetrics] = useState({ rtt: null, jitter: null, packetLoss: 0, bitrate: null })
  const [adaptiveQuality, setAdaptiveQuality] = useState('high')
  const [adaptiveEnabled, setAdaptiveEnabled] = useState(true)
  const [qualityMode, setQualityMode] = useState('auto')
  const [activeResolution, setActiveResolution] = useState('1280×720')
  const [recoveryTime, setRecoveryTime] = useState(null)
  const [iceState, setIceState] = useState('unknown')
  const [recoveryHistory, setRecoveryHistory] = useState(() => {
    const startedAt = Number(sessionStorage.getItem('meetflow_recovery_started_at'))
    return startedAt ? [{ state: 'ICE restart requested', duration: null, at: new Date(startedAt).toLocaleTimeString() }] : []
  })
  const disconnectedAtRef = useRef(null)
  const appliedQualityRef = useRef('high')
  const qualityCandidateRef = useRef('high')
  const qualityStableSinceRef = useRef(Date.now())
  const qualityChangeRef = useRef(Promise.resolve())
  const adaptiveEnabledRef = useRef(true)
  useEffect(() => {
    const receive = (payload, participant) => {
      try { const parsed = JSON.parse(new TextDecoder().decode(payload)); setMessages(prev => [...prev, { text: parsed.text, name: participant?.name || 'Guest', id: `${Date.now()}-${Math.random()}` }]) } catch {}
    }
    room.on(RoomEvent.DataReceived, receive)
    return () => room.off(RoomEvent.DataReceived, receive)
  }, [room])
  useEffect(() => {
    const updateConnectionState = state => {
      setConnectionState(state)
      if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
        disconnectedAtRef.current = disconnectedAtRef.current || Date.now()
      } else if (state === ConnectionState.Connected) {
        const startedAt = disconnectedAtRef.current || Number(sessionStorage.getItem('meetflow_recovery_started_at'))
        if (!startedAt) return
        const duration = Date.now() - startedAt
        setRecoveryTime(duration)
        setRecoveryHistory(history => [{ state: 'recovered', duration, at: new Date().toLocaleTimeString() }, ...history].slice(0, 5))
        disconnectedAtRef.current = null
        sessionStorage.removeItem('meetflow_recovery_started_at')
      }
    }
    room.on(RoomEvent.ConnectionStateChanged, updateConnectionState)
    return () => room.off(RoomEvent.ConnectionStateChanged, updateConnectionState)
  }, [room])
  useEffect(() => {
    const startedAt = Number(sessionStorage.getItem('meetflow_recovery_started_at'))
    if (room.state === ConnectionState.Connected && startedAt) {
      const duration = Date.now() - startedAt
      setRecoveryTime(duration)
      setRecoveryHistory(history => [{ state: 'recovered', duration, at: new Date().toLocaleTimeString() }, ...history].slice(0, 5))
      sessionStorage.removeItem('meetflow_recovery_started_at')
    }
  }, [room])
  useEffect(() => {
    let active = true
    const collectMetrics = async () => {
      try {
        const reports = []
        const cameraPublication = localParticipant.getTrackPublication(Track.Source.Camera)
        if (cameraPublication?.track?.sender) reports.push(await cameraPublication.track.sender.getStats())
        for (const participant of room.remoteParticipants.values()) {
          for (const publication of participant.trackPublications.values()) {
            if (publication.track?.receiver) reports.push(await publication.track.receiver.getStats())
          }
        }
        if (!active || reports.length === 0) return

        const combined = new Map()
        reports.forEach(report => report.forEach((stat, id) => combined.set(id, stat)))
        const metrics = readNetworkMetrics(combined)
        const cameraTrack = cameraPublication?.track
        const bitrate = typeof cameraTrack?.currentBitrate === 'number' && cameraTrack.currentBitrate > 0 && cameraTrack.currentBitrate <= 100_000_000
          ? cameraTrack.currentBitrate
          : null
        const nextMetrics = { ...metrics, bitrate }
        setNetworkMetrics(nextMetrics)
        setIceState(metrics.iceState)

        if (adaptiveEnabledRef.current) {
          const desiredQuality = getAdaptiveQuality(nextMetrics)
          const currentQuality = appliedQualityRef.current
          const now = Date.now()

          if (qualityCandidateRef.current !== desiredQuality) {
            qualityCandidateRef.current = desiredQuality
            qualityStableSinceRef.current = now
          }

          const qualityDropped = QUALITY_RANK[desiredQuality] < QUALITY_RANK[currentQuality]
          const qualityStableLongEnough = now - qualityStableSinceRef.current >= QUALITY_UPGRADE_DELAY_MS
          const qualityImproved = QUALITY_RANK[desiredQuality] > QUALITY_RANK[currentQuality]
          const nextQuality = qualityDropped || (qualityImproved && qualityStableLongEnough) ? desiredQuality : currentQuality

          if (nextQuality !== currentQuality && cameraTrack?.setPublishingLayers) {
            appliedQualityRef.current = nextQuality
            setAdaptiveQuality(nextQuality)
            const selected = nextQuality === 'high' ? VideoQuality.HIGH : nextQuality === 'medium' ? VideoQuality.MEDIUM : VideoQuality.LOW
            qualityChangeRef.current = qualityChangeRef.current.then(async () => {
              await applyCameraResolution(cameraTrack, nextQuality)
              await new Promise(resolve => setTimeout(resolve, 250))
              await cameraTrack.setPublishingLayers(false, [
                { quality: VideoQuality.LOW, enabled: true },
                { quality: VideoQuality.MEDIUM, enabled: selected !== VideoQuality.LOW },
                { quality: VideoQuality.HIGH, enabled: selected === VideoQuality.HIGH }
              ])
            })
          }
        }
      } catch {
        if (active) setNetworkMetrics(previous => ({ ...previous, bitrate: null }))
      }
    }

    collectMetrics()
    const interval = setInterval(collectMetrics, 4000)
    return () => { active = false; clearInterval(interval) }
  }, [localParticipant, room])
  async function setManualQuality(quality) {
    const cameraPublication = localParticipant.getTrackPublication(Track.Source.Camera)
    const cameraTrack = cameraPublication?.track
    if (!cameraTrack) {
      setMeetingActionError('Camera is unavailable. Start your camera before changing quality.')
      return
    }
    setMeetingActionError('')
    setAdaptiveEnabled(false)
    adaptiveEnabledRef.current = false
    setQualityMode('manual')
    setAdaptiveQuality(quality)
    appliedQualityRef.current = quality
    qualityChangeRef.current = qualityChangeRef.current.then(async () => {
      try {
        const settings = await applyCameraResolution(cameraTrack, quality)
        setActiveResolution(`${settings.width}×${settings.height}`)
        await new Promise(resolve => setTimeout(resolve, 250))
        const selected = quality === 'high' ? VideoQuality.HIGH : quality === 'medium' ? VideoQuality.MEDIUM : VideoQuality.LOW
        await cameraTrack.setPublishingLayers(false, [
          { quality: VideoQuality.LOW, enabled: true },
          { quality: VideoQuality.MEDIUM, enabled: selected !== VideoQuality.LOW },
          { quality: VideoQuality.HIGH, enabled: selected === VideoQuality.HIGH }
        ])
      } catch (error) {
        setMeetingActionError(error?.message || 'Could not change video quality.')
      }
    })
  }
  function toggleAdaptiveQuality() {
    const enabled = !adaptiveEnabled
    setAdaptiveEnabled(enabled)
    adaptiveEnabledRef.current = enabled
    setQualityMode(enabled ? 'auto' : 'manual')
    if (enabled) {
      qualityCandidateRef.current = adaptiveQuality
      qualityStableSinceRef.current = Date.now()
    }
  }
  async function restartIce() {
    setMeetingActionError('')
    const startedAt = Date.now()
    disconnectedAtRef.current = startedAt
    sessionStorage.setItem('meetflow_recovery_started_at', String(startedAt))
    setRecoveryHistory(history => [{ state: 'ICE restart requested', duration: null, at: new Date().toLocaleTimeString() }, ...history].slice(0, 5))
    try {
      const publisher = room.engine?.pcManager?.publisher
      if (publisher?._pc?.restartIce) {
        publisher._pc.restartIce()
        await new Promise(resolve => setTimeout(resolve, 900))
      }
      onReconnect()
    } catch (error) {
      disconnectedAtRef.current = null
      sessionStorage.removeItem('meetflow_recovery_started_at')
      setMeetingActionError(error?.message || 'ICE restart could not be completed.')
    }
  }
  async function sendMessage(e) {
    e.preventDefault(); if (!message.trim()) return
    const text = message.trim()
    try {
      await localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ text })), { reliable: true })
      setMessages(prev => [...prev, { text, name: localParticipant.name || 'You', id: `${Date.now()}` }]); setMessage('')
    } catch {
      setMeetingActionError('Could not send the chat message. Check your LiveKit connection.')
    }
  }
  async function copyInvite() {
    try {
      const inviteUrl = new URL(PUBLIC_APP_URL || location.href)
      inviteUrl.search = ''
      inviteUrl.hash = ''
      inviteUrl.searchParams.set('room', roomName)
      await navigator.clipboard.writeText(`${inviteUrl.toString()}\nMeeting code: ${roomName}`)
      setCopied(true)
      setTimeout(()=>setCopied(false),1800)
    } catch {
      setMeetingActionError(`Meeting code: ${roomName}`)
    }
  }
  async function toggleMicrophone() {
    try { await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled) }
    catch { setMeetingActionError('Microphone permission could not be changed.') }
  }
  async function toggleCamera() {
    try { await localParticipant.setCameraEnabled(!isCameraEnabled) }
    catch { setMeetingActionError('Camera permission could not be changed.') }
  }
  async function toggleScreenShare() {
    setMeetingActionError('')
    try {
      await localParticipant.setScreenShareEnabled(!isScreenShareEnabled)
    } catch (error) {
      console.error('Screen sharing failed:', error)
      if (error?.name === 'NotAllowedError') {
        setMeetingActionError('Screen sharing was canceled or blocked. Select a screen or window and allow sharing.')
      } else if (error?.name === 'NotFoundError') {
        setMeetingActionError('No shareable screen or window was found.')
      } else if (error?.name === 'NotSupportedError' || !navigator.mediaDevices?.getDisplayMedia) {
        setMeetingActionError('Screen sharing is not supported by this browser. Open MeetFlow in a current Chrome, Edge, Firefox, or Safari browser.')
      } else {
        setMeetingActionError(error?.message || 'Screen sharing is unavailable. Check that the meeting is connected and browser sharing is allowed.')
      }
    }
  }
  return <div className="meeting-shell">
    <header className="meeting-header">
      <div className="brand"><span className="brand-icon"><Video size={18}/></span> MeetFlow</div>
      <div className="room-label"><span className={`live-dot ${connectionState !== ConnectionState.Connected ? 'reconnecting' : ''}`}></span>{connectionState}</div>
      <button type="button" className="network-toggle" onClick={()=>setNetworkOpen(!networkOpen)}>Network</button>
      <button type="button" className="invite-btn" onClick={copyInvite}><Copy size={15}/>{copied?'Copied!':'Copy invite'}</button>
    </header>
    <div className="meeting-body">
      <section className="stage">
        <div className="stage-top">
          <div><div className="stage-kicker">LIVE MEETING</div></div>
          <div className="participant-count"><Users size={16}/>{participants.length} participants</div>
        </div>
        {networkOpen&&<section className="network-panel" aria-label="Network diagnostics">
          <div><span>RTT</span><strong>{networkMetrics.rtt===null?'--':`${Math.round(networkMetrics.rtt)} ms`}</strong></div>
          <div><span>Jitter</span><strong>{networkMetrics.jitter===null?'--':`${Math.round(networkMetrics.jitter)} ms`}</strong></div>
          <div><span>Packet loss</span><strong>{networkMetrics.packetLoss.toFixed(1)}%</strong></div>
          <div><span>Bitrate</span><strong>{networkMetrics.bitrate===null?'--':networkMetrics.bitrate>=1_000_000?`${(networkMetrics.bitrate/1_000_000).toFixed(1)} Mbps`:`${(networkMetrics.bitrate/1000).toFixed(1)} kbps`}</strong></div>
          <div><span>Video quality</span><strong className={`quality-${adaptiveQuality}`}>{adaptiveQuality}</strong></div>
          <div><span>Recovery</span><strong>{recoveryTime===null?'--':`${Math.round(recoveryTime/1000)} s`}</strong></div>
          <div><span>ICE state</span><strong>{iceState}</strong></div>
          <div className="quality-policy" aria-label="Video quality selection">
            <button type="button" className={adaptiveQuality==='high'?'active':''} onClick={()=>setManualQuality('high')}><b>720p</b></button>
            <button type="button" className={adaptiveQuality==='medium'?'active':''} onClick={()=>setManualQuality('medium')}><b>480p</b></button>
            <button type="button" className={adaptiveQuality==='low'?'active':''} onClick={()=>setManualQuality('low')}><b>360p</b></button>
          </div>
          <p className="quality-hysteresis">{qualityMode==='auto'?'Automatic quality is active. Quality increases only after 8 seconds of stable network conditions.':'Manual quality is active. Select a tier to change resolution.'}</p>
          <button type="button" onClick={toggleAdaptiveQuality}>{adaptiveEnabled?'Disable':'Enable'} adaptive quality</button>
          <button type="button" onClick={restartIce}>Restart ICE</button>
          <div className="recovery-history" aria-label="Recovery history">
            <strong>Recovery history</strong>
            {recoveryHistory.length===0?<span>No recovery events yet.</span>:recoveryHistory.map((entry,index)=><span key={`${entry.at}-${index}`}>{entry.state}{entry.duration===null?'':` in ${Math.round(entry.duration/1000)} s`} · {entry.at}</span>)}
          </div>
          <span className="recovery-status">{connectionState === ConnectionState.Reconnecting || connectionState === ConnectionState.SignalReconnecting ? 'Recovering connection…' : 'Automatic recovery enabled'}</span>
        </section>}
        <div className="video-grid">
          {tracks.map(track=><div className="video-tile" data-local={track.participant.isLocal ? 'true' : 'false'} key={`${track.participant.identity}-${track.source}`}><VideoTrack trackRef={track}/><div className="tile-name">{track.participant.name||track.participant.identity}{track.participant.isLocal?' (You)':''}</div>{track.participant.isLocal&&track.source===Track.Source.Camera&&<div className="resolution-badge">{activeResolution}</div>}</div>)}
          {tracks.length===0&&<div className="empty-video"><Video size={34}/><p>Waiting for participants…</p></div>}
        </div>
        {meetingActionError&&<div className="meeting-action-error" role="alert">{meetingActionError}</div>}
        <div className="controls">
          <button type="button" className={`control ${!isMicrophoneEnabled?'off':''}`} onClick={toggleMicrophone}>{isMicrophoneEnabled?<Mic/>:<MicOff/>}<span>{isMicrophoneEnabled?'Mute':'Unmute'}</span></button>
          <button type="button" className={`control ${!isCameraEnabled?'off':''}`} onClick={toggleCamera}>{isCameraEnabled?<Video/>:<VideoOff/>}<span>{isCameraEnabled?'Stop video':'Start video'}</span></button>
          <button type="button" className={`control ${isScreenShareEnabled?'selected':''}`} onClick={toggleScreenShare}><MonitorUp/><span>{isScreenShareEnabled?'Stop sharing':'Share screen'}</span></button>
          <button type="button" className={`control ${chatOpen?'selected':''}`} onClick={()=>setChatOpen(!chatOpen)}><MessageCircle/><span>Chat</span></button>
          <button type="button" className="leave-btn" onClick={onLeave}><PhoneOff size={18}/><span>Leave</span></button>
        </div>
      </section>
      {chatOpen&&<aside className="chat-panel">
        <div className="chat-head"><div><h3>Meeting chat</h3><small>Messages shared with everyone</small></div><button type="button" className="icon-btn" onClick={()=>setChatOpen(false)}><X size={18}/></button></div>
        <div className="chat-messages">
          {messages.map(m=><div className="chat-message" key={m.id}><b>{m.name}</b><p>{m.text}</p></div>)}
          {messages.length===0&&<div className="chat-empty">No messages yet. Say hello 👋</div>}
        </div>
        <form className="chat-form" onSubmit={sendMessage}><input value={message} onChange={e=>setMessage(e.target.value)} placeholder="Write a message…"/><button type="submit" aria-label="Send message"><ArrowRight size={18}/></button></form>
      </aside>}
    </div>
  </div>
}
