import assert from 'node:assert/strict'

// Hold the server replies so late responses, including ignored aborts, arrive
// in a deterministic order. Exercise the actual compiler and installed runtime.
export async function checkRepeatableOrder(browser, app, mode) {
  const page = await browser.newPage()
  const errors = []
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  const doc =
    '<!doctype html><div id="app">' + (mode === 'hydrate' ? app.repeatableMarkup : '') + '</div>'
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: doc }))
  await page.addInitScript(() => {
    window.requests = []
    window.fetch = (url, init) =>
      new Promise((resolve) => {
        const endpoint = new URL(url, location.href)
        window.requests.push({
          code: endpoint.searchParams.get('code'),
          account: endpoint.searchParams.get('account'),
          data: init?.body && JSON.parse(init.body),
          signal: init?.signal,
          finish: (valid, status) => resolve(new Response(JSON.stringify({ valid }), { status })),
        })
      })
  })
  const row = (id) => page.locator('[data-row="' + id + '"]')
  const field = (id) => row(id).locator('input')
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click()
  const wait = async (index, code, account = 'A') => {
    await page.waitForFunction((n) => window.requests.length > n, index)
    const data = await page.evaluate((n) => {
      const { code, account, data } = window.requests[n]
      return data ?? { code, account }
    }, index)
    if (code) assert.deepEqual(data, { code, account })
    return data
  }
  const reply = (index, valid = true, status = 200) =>
    page.evaluate(([i, ok, http]) => window.requests[i].finish(ok, http), [index, valid, status])
  const aborted = (index) => page.waitForFunction((n) => window.requests[n].signal.aborted, index)
  const count = () => page.evaluate(() => window.requests.length)
  const show = (text) => page.getByText(text, { exact: true }).first().waitFor()
  async function checkEcho(id, message) {
    const input = field(id)
    await input.dispatchEvent('input')
    await input.dispatchEvent('change')
    assert.equal(await input.evaluate((node) => node.validationMessage), message)
    assert.equal(await input.evaluate((node) => node.form.checkValidity()), false)
  }
  try {
    // Only this first session is reset. The application below also verifies
    // that the restored draft survives a reload with real session storage.
    await page.goto('http://127.0.0.1/lines')
    await page.addScriptTag({ path: app[mode] })
    await field(1).fill('NEW')
    await wait(0, 'NEW')
    await reply(0)
    await show('Verified')
    await click('Save')
    assert.equal((await wait(1)).lines[0].code, 'NEW')
    await field(1).fill('PRINT')
    await reply(1)
    await show('Edited')
    await click('Save')
    await wait(2, 'PRINT')
    await reply(2)
    assert.equal((await wait(3)).lines[0].code, 'PRINT')
    await reply(3)
    await show('Clean')

    // Dispatch each pair in one task, before the keyed list can reconcile.
    await field(1).evaluate((input) => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      input.value = 'INTERMEDIATE'
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      input.value = 'PRINT'
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    })
    await wait(4, 'INTERMEDIATE')
    await aborted(4)
    await reply(4, false)
    assert.equal(await field(1).inputValue(), 'PRINT')
    await click('Save')
    assert.equal((await wait(5)).lines[0].code, 'PRINT')
    await reply(5)
    await show('Clean')
    await click('Add item')
    await row(3)
      .getByRole('button', { name: 'Move up' })
      .evaluate((b) => {
        b.click()
        b.click()
      })
    const ids = () =>
      page.locator('[data-row]').evaluateAll((rows) => rows.map((r) => r.dataset.row))
    assert.deepEqual(await ids(), ['3', '1', '2'])
    await click('Remove', row(3))
    await page.getByRole('button', { name: 'Remove' }).evaluateAll(([a, b]) => {
      a.click()
      b.click()
    })
    assert.deepEqual(await ids(), ['2'])
    await click('Save')
    assert.deepEqual((await wait(6)).lines, [{ id: '2', code: 'FRAME' }])
    await reply(6)
    await show('Clean')

    await page.evaluate(() => {
      window.dispose()
      sessionStorage.clear()
    })
    await page.reload()
    await page.addScriptTag({ path: app[mode] })
    assert.equal(await field(1).inputValue(), 'PRINT')
    await field(2).fill('LATE')
    await wait(0, 'LATE')
    await field(2).fill('BAD')
    await wait(1, 'BAD')
    await aborted(0)
    await reply(1, false)
    await show('Unknown product')
    await checkEcho(2, 'Unknown product')
    await reply(0)
    await field(2).focus()
    await row(2)
      .getByRole('button', { name: 'Move up' })
      .evaluate((b) => b.click())
    assert.equal(await page.locator('[data-row]').first().getAttribute('data-row'), '2')
    assert.equal(await field(2).evaluate((n) => document.activeElement === n), true)
    assert.match(await row(2).innerText(), /Unknown product/)
    await field(2).fill('GOOD')
    await wait(2, 'GOOD')
    await reply(2, false, 503)
    await show('Check failed')
    await checkEcho(2, 'Check failed')
    await click('Retry', row(2))
    await wait(3, 'GOOD')
    await page.locator('form').evaluate((f) => {
      f.requestSubmit()
      f.requestSubmit()
    })
    assert.equal(await count(), 4)
    // The first submit captured the previous order. Moving a line releases
    // the submission, but a new submit shares the still-applicable lookup.
    await click('Move up', row(1))
    await show('Edited')
    await click('Save')
    assert.equal(await count(), 4)
    assert.equal(await page.evaluate(() => window.requests[3].signal.aborted), false)
    await reply(3)
    const saved = await wait(4)
    assert.deepEqual(saved, {
      account: 'A',
      lines: [
        { id: '1', code: 'PRINT' },
        { id: '2', code: 'GOOD' },
      ],
    })
    await show('Saving')
    for (const name of ['Discard', 'Account B', 'Reset']) {
      assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled())
    }
    await field(1).fill('NEWER')
    await wait(5, 'NEWER')
    await reply(4)
    await reply(5)
    await show('Edited')
    assert.equal(await count(), 6)
    await click('Reset')
    assert.equal(await field(1).inputValue(), 'PRINT')
    assert.equal(await field(2).inputValue(), 'GOOD')
    await click('Add item')
    await field(3).fill('REMOVE')
    await wait(6, 'REMOVE')
    await click('Remove', row(3))
    await aborted(6)
    await reply(6, false)
    assert.equal(await row(3).count(), 0)
    await field(1).fill('OLD')
    await wait(7, 'OLD')
    await click('Account B')
    await aborted(7)
    await reply(7, false)
    assert.equal(await field(1).inputValue(), 'PRINT')
    assert.equal(await page.getByText('Unknown product').count(), 0)
    await field(1).fill('BETA')
    await wait(8, 'BETA', 'B')
    await click('Discard')
    await aborted(8)
    await reply(8, false)
    await field(1).fill('KEPT')
    await wait(9, 'KEPT', 'B')
    await reply(9)
    await show('Verified')
    // A failed post must keep the draft and allow a second submission.
    await click('Save')
    const pendingSave = await wait(10)
    assert.equal(pendingSave.account, 'B')
    await reply(10, false, 503)
    await show('Save failed')
    await click('Save')
    assert.deepEqual(await wait(11), pendingSave)
    await reply(11)
    await show('Clean')

    // Confirming a composition cannot submit an earlier value.
    await field(1).evaluate((input) => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      input.value = 'DRAFT'
      input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
      input.form.requestSubmit()
    })
    assert.equal(await count(), 12)
    await field(1).evaluate((input) =>
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })),
    )
    await wait(12, 'DRAFT', 'B')
    await click('Reset')
    await aborted(12)
    await reply(12, false)
    assert.equal(await field(1).inputValue(), 'KEPT')
    await field(1).fill('REOPEN')
    await wait(13, 'REOPEN', 'B')
    await reply(13)
    await show('Verified')
    await page.reload()
    await page.addScriptTag({ path: app[mode] })
    await click('Account B')
    assert.equal(await field(1).inputValue(), 'REOPEN')
    await page.waitForFunction(() =>
      window.requests.some((r) => r.code === 'REOPEN' && r.account === 'B'),
    )
    const last = (await count()) - 1
    await click('Discard')
    await aborted(last)
    await reply(last, false)
    assert.equal(await field(1).inputValue(), 'KEPT')
    await field(1).fill('CLOSE')
    await wait(last + 1, 'CLOSE', 'B')
    await page.evaluate(() => window.dispose())
    await aborted(last + 1)
    await reply(last + 1, false)
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(mode, errors, await page.locator('body').innerText(), await count())
    throw error
  } finally {
    await page.close()
  }
}
