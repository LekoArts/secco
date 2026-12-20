function setupDemo(lab) {
  const initial = lab.cloneNode(true)
  const run = lab.querySelector('.run')
  const input = lab.querySelector('input')
  const save = lab.querySelector('.save')
  const output = lab.querySelector('output')
  const log = lab.querySelector('.log')
  const restart = lab.querySelector('.restart')
  run.onclick = () => {
    if (!input.disabled) {
      lab.replaceWith(initial)
      setupDemo(initial)
      initial.querySelector('.run').focus()
      return
    }
    lab.dataset.state = 'watching'
    lab.querySelector('.hint').textContent = 'Edit the greeting or save the suggested change.'
    log.textContent = 'Created .seccorc · Watching @acme/greet'
    run.textContent = 'Reset demo'
    input.disabled = false
    input.value = 'Ciao, Ada!'
    if (matchMedia('(pointer:fine)').matches) {
      input.focus()
      input.select()
    }
    save.disabled = false
  }
  input.oninput = () => {
    save.disabled = !input.value.trim() || input.value === output.textContent
  }
  lab.querySelector('form').onsubmit = async (event) => {
    event.preventDefault()
    if (save.disabled)
      return
    input.readOnly = true
    save.disabled = true
    lab.dataset.state = 'saving'
    save.textContent = 'Saving…'
    log.textContent = 'Saved acme-greet/index.js'
    await new Promise(resolve => setTimeout(resolve, 450))
    log.textContent = 'Copied index.js → my-app/node_modules/@acme/greet/index.js'
    lab.dataset.state = 'copying'
    restart.textContent = 'Restarting…'
    await new Promise(resolve => setTimeout(resolve, 550))
    lab.dataset.state = 'synced'
    lab.querySelector('.hint').textContent = 'Your app picked up the change. Try another greeting.'
    save.textContent = 'Save file'
    restart.textContent = 'Node restarted my-app'
    output.textContent = input.value
    output.classList.add('changed')
    input.readOnly = false
    if (lab.isConnected && document.activeElement === document.body && matchMedia('(pointer:fine)').matches)
      input.focus({ preventScroll: true })
  }
}
function setupCopy() {
  const copy = document.querySelector('.copy')
  const status = document.querySelector('small')
  const original = status.cloneNode(true)
  let reset
  copy.onclick = async () => {
    const code = copy.previousElementSibling
    clearTimeout(reset)
    status.textContent = 'Copying…'
    try {
      await navigator.clipboard.writeText(code.textContent)
      status.textContent = 'Copied. Paste in your app’s terminal.'
    }
    catch {
      window.getSelection().selectAllChildren(code)
      status.textContent = 'Clipboard blocked. Copy the selected text.'
    }
    reset = setTimeout(() => status.replaceChildren(...original.cloneNode(true).childNodes), 2400)
  }
}

setupDemo(document.querySelector('.lab'))
setupCopy()
