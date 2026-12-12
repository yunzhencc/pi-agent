import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'

export function readOrCreateConfigKey(path: string): Buffer {
  try {
    return readFileSync(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  const temporary = `${path}.${randomUUID()}`
  const handle = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(handle, randomBytes(32))
    }
    finally {
      closeSync(handle)
    }
    try {
      linkSync(temporary, path)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw error
    }
    return readFileSync(path)
  }
  finally {
    unlinkSync(temporary)
  }
}

export function encryptConfigSecret(path: string, scope: string, secret: string): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', readOrCreateConfigKey(path), nonce)
  cipher.setAAD(Buffer.from(scope))
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ])
  return Buffer.concat([
    nonce,
    cipher.getAuthTag(),
    ciphertext,
  ]).toString('base64')
}

export function decryptConfigSecret(path: string, scope: string, secret: string): string {
  const encrypted = Buffer.from(secret, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', readFileSync(path), encrypted.subarray(0, 12))
  decipher.setAAD(Buffer.from(scope))
  decipher.setAuthTag(encrypted.subarray(12, 28))
  return Buffer.concat([
    decipher.update(encrypted.subarray(28)),
    decipher.final(),
  ]).toString('utf8')
}
