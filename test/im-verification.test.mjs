import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PinVerification } from '../lib/im/src/im/verification.js'
import { weixinPlatform } from '../lib/im/src/im/platform.js'

test('unsupported prompts use one-time verification challenges and mark same-QR retries', async t => {
  const pins = new PinVerification()
  const notices = []
  const answers = [
    { qrcode: 'q', qrcode_img_content: 'https://example.org/actual-qr' },
    { status: 'need_verifycode' }, { status: 'need_verifycode' },
    { status: 'confirmed', bot_token: 'token', ilink_bot_id: 'bot', ilink_user_id: 'owner' },
  ]
  const submitted = []
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url.pathname.endsWith('/get_bot_qrcode')) return Response.json(answers.shift())
    const code = url.searchParams.get('verify_code')
    if (code !== null) submitted.push(code)
    return Response.json(answers.shift())
  })
  const refused = Object.assign(new Error('unsupported prompt'), { name: 'PromptRefused', code: 'prompt' })
  const platform = weixinPlatform('', {}, undefined, pins)
  const provision = platform.provision({
    signal: new AbortController().signal,
    notify(notice) {
      notices.push(notice)
      if (notice.code?.startsWith('wx-pin-')) {
        const match = /^wx-pin-([a-f0-9]{32})(-retry)?$/u.exec(notice.code)
        assert.ok(match)
        assert.equal(notice.url, 'https://example.org/actual-qr')
        assert.equal(notice.message, '输入手机微信显示的数字')
        assert.equal(pins.submit(match[1], match[2] ? '654321' : '123456'), true)
        assert.equal(pins.submit(match[1], '999999'), false)
      }
    },
    prompt: async () => { throw refused },
  })
  const auth = await provision
  assert.equal(auth.appId, 'bot')
  assert.deepEqual(submitted, ['123456', '654321'])
  const challenges = notices.filter(notice => notice.code?.startsWith('wx-pin-'))
  assert.equal(challenges.length, 2)
  assert.match(challenges[0].code, /^wx-pin-[a-f0-9]{32}$/u)
  assert.match(challenges[1].code, /^wx-pin-[a-f0-9]{32}-retry$/u)
  pins.close()
})

test('aborted verification challenge is removed and rejects promptly', async () => {
  const pins = new PinVerification()
  const controller = new AbortController()
  const pending = pins.ask(controller.signal, () => {}, 'https://example.org/qr', false)
  controller.abort(new DOMException('Aborted', 'AbortError'))
  await assert.rejects(pending, { name: 'AbortError' })
})
