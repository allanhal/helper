import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Node 25 and later have their own localStorage, unusable without a file, which hides jsdom's
const { jsdom } = globalThis as { jsdom?: { window: Window } }
if (jsdom && typeof localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', { value: jsdom.window.localStorage, configurable: true })
}

afterEach(() => {
  cleanup()
  if (typeof localStorage !== 'undefined') localStorage.clear()
})
