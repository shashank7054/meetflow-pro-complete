import jwt from 'jsonwebtoken'

export function signToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), name: user.name, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: '7d', issuer: 'meetflow-pro', audience: 'meetflow-pro-api', algorithm: 'HS256' }
  )
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return res.status(401).json({ error: 'Please log in to continue.' })
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: 'meetflow-pro',
      audience: 'meetflow-pro-api',
      algorithms: ['HS256']
    })
    next()
  } catch {
    return res.status(401).json({ error: 'Your session has expired. Please log in again.' })
  }
}
