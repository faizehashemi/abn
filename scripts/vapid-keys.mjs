#!/usr/bin/env node
// Generates a VAPID key pair for browser notifications (web push).
//   node scripts/vapid-keys.mjs
// Put the public key in wrangler.jsonc vars (VAPID_PUBLIC_KEY) and the private key in a secret:
//   npx wrangler secret put VAPID_PRIVATE_KEY
import { webcrypto as crypto } from 'node:crypto'
const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
const pub = Buffer.from(await crypto.subtle.exportKey('raw', k.publicKey)).toString('base64url')
const d = (await crypto.subtle.exportKey('jwk', k.privateKey)).d
console.log(`VAPID_PUBLIC_KEY=${pub}\nVAPID_PRIVATE_KEY=${d}`)
