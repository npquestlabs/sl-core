import { closeRenderer } from '../src/documents/renderer'

// Each test file may start a headless Chrome on its first PDF: close it after
// the file's tests, or Jest waits on the open process
afterAll(async () => {
  await closeRenderer()
})
