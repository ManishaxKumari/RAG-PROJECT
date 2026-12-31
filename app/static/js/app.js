// Atlas interface. Server and document text is always added as text, never as HTML.
const $ = id => document.getElementById(id);
const MAX_BYTES = 10 * 1024 * 1024;
const FILE_TYPES = ['.pdf', '.docx', '.txt', '.md'];

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, Math.max(4000, message.length * 70));
}

async function api(path, body, method = body ? 'POST' : 'GET') {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Error('Can’t reach Atlas. Check that it’s still running, then try again.');
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  if (res.status === 401) location.href = '/login';
  const detail = typeof data?.detail === 'string' ? data.detail : '';
  if (detail.startsWith('Input guardrail')) {
    throw Object.assign(Error('This question was blocked by the safety filter. Try wording it differently.'), { blocked: true });
  }
  throw Error(detail || 'Something went wrong. Wait a moment, then try again.');
}

const formatDate = value => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/* ---------- Pages ---------- */

const loaders = { ask: loadIntro, documents: loadDocuments, approvals: loadApprovals, activity: loadActivity };

function showPage() {
  const name = location.hash.slice(1) in loaders ? location.hash.slice(1) : 'ask';
  for (const page of Object.keys(loaders)) $(page).hidden = page !== name;
  document.querySelectorAll('nav a').forEach(a => {
    if (a.hash === '#' + name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.title = name === 'ask' ? 'Atlas' : `${name[0].toUpperCase()}${name.slice(1)} – Atlas`;
  window.scrollTo(0, 0);
  loaders[name]();
}
addEventListener('hashchange', showPage);

/* ---------- Ask ---------- */

let conversationId = sessionStorage.getItem('atlas_conversation_id');
let busy = false;

function startConversation() {
  conversationId = crypto.randomUUID();
  sessionStorage.setItem('atlas_conversation_id', conversationId);
}

function updateAskPage() {
  const started = $('thread').childElementCount > 0;
  $('intro').hidden = started;
  $('newChat').hidden = !started;
}

function setQuestion(text) {
  $('question').value = text;
  resizeQuestion();
  $('question').focus();
}

function resizeQuestion() {
  const box = $('question');
  box.style.height = 'auto';
  box.style.height = box.scrollHeight + 2 + 'px';
}

const summaryQuestion = title => `Give me a short summary of ${title}`;

async function loadIntro() {
  if (!$('intro').hidden) {
    try {
      const { documents } = await api('/api/documents');
      const ready = documents.filter(d => d.status === 'ready');
      if (!ready.length) {
        $('introText').replaceChildren('Add a document first, then ask questions about it. ', el('a', { href: '#documents', textContent: 'Add a document' }));
        $('introDocs').replaceChildren();
        return;
      }
      $('introText').textContent = 'You’ll get an answer with the passage it came from. These are ready to search:';
      const rows = ready.slice(0, 5).map(d => el('li', {},
        el('span', { className: 'row-main', textContent: d.title }),
        el('button', { type: 'button', className: 'text-button', textContent: 'Summarise', ariaLabel: `Summarise ${d.title}`, onclick: () => ask(summaryQuestion(d.title)) })));
      if (ready.length > 5) rows.push(el('li', {}, el('a', { href: '#documents', textContent: `See all ${ready.length} documents` })));
      $('introDocs').replaceChildren(...rows);
    } catch (error) {
      $('introText').textContent = error.message;
    }
  }
}

// Adds text with **bold**, `code` and [1] citations.
function addInline(parent, text, onCite) {
  for (const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[\d+(?:\s*,\s*\d+)*\])/)) {
    if (/^\*\*.+\*\*$/.test(part)) addInline(parent.appendChild(el('strong')), part.slice(2, -2), onCite);
    else if (/^`.+`$/.test(part)) parent.append(el('code', { textContent: part.slice(1, -1) }));
    else if (/^\[\d/.test(part)) {
      for (const number of part.match(/\d+/g)) {
        parent.append(el('button', { type: 'button', className: 'cite', textContent: `[${number}]`, ariaLabel: `Show source ${number}`, onclick: () => onCite(number) }));
      }
    } else parent.append(part);
  }
}

function renderAnswer(text, onCite) {
  // Answers restored from history have no saved sources, so their markers are left out.
  if (!onCite) text = text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '');
  const root = el('div', { className: 'answer' });
  let block = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const item = line.match(/^(?:[-*•]|(\d+)[.)])\s+(.*)/);
    if (!line) { if (block?.tagName === 'P') block = null; continue; }
    if (item) {
      const tag = item[1] ? 'OL' : 'UL';
      if (block?.tagName !== tag) {
        block = root.appendChild(el(tag));
        if (item[1]) block.start = Number(item[1]);
      }
      addInline(block.appendChild(el('li')), item[2], onCite);
    } else {
      const heading = line.match(/^#{1,6}\s+(.*)/);
      if (heading || block?.tagName !== 'P') block = root.appendChild(el('p'));
      else block.append(el('br'));
      addInline(heading ? block.appendChild(el('strong')) : block, heading ? heading[1] : line, onCite);
      if (heading) block = null;
    }
  }
  return root;
}

// The wording the assistant is told to use when the documents don't cover a question.
const NOT_FOUND = /(cannot|can't|could not|couldn't) find (an authorized|a supported|supporting evidence|enough|sufficient)/i;

function plainAnswer(text) {
  return NOT_FOUND.test(text) && text.length < 200 ? 'I couldn’t find an answer to that in your documents.' : text;
}

function renderResult(result) {
  if (result.status === 'pending_approval') {
    refreshPending();
    return [el('p', {}, 'This needs a decision before anything happens. It’s waiting in ', el('a', { href: '#approvals', textContent: 'Approvals' }), '.')];
  }
  const answer = plainAnswer(result.answer);
  if (result.status === 'no_evidence' || answer !== result.answer) {
    return [el('p', { textContent: answer }), el('p', {}, el('a', { href: '#documents', textContent: 'Add a document' }))];
  }
  const nodes = [];
  const cited = new Set((result.answer.match(/\[\d+(?:\s*,\s*\d+)*\]/g) || []).flatMap(m => m.match(/\d+/g)));
  // Search also returns loose matches, so only list the passages the answer used.
  const sources = (result.sources || []).filter(s => cited.has(String(s.index)));
  const panels = {};
  nodes.push(renderAnswer(result.answer, number => {
    const panel = panels[number];
    if (!panel) return;
    panel.open = true;
    panel.scrollIntoView({ block: 'nearest' });
  }));

  if (sources.length) {
    const list = el('div', { className: 'sources' });
    for (const s of sources) {
      const excerpt = s.excerpt.length >= 320 ? s.excerpt + '…' : s.excerpt;
      const where = /\.pdf$/i.test(s.title) ? `, page ${s.page}` : '';
      panels[s.index] = list.appendChild(el('details', {},
        el('summary', { textContent: `[${s.index}] ${s.title}${where}` }),
        el('blockquote', { textContent: excerpt })));
    }
    nodes.push(list, feedbackRow());
  } else if (result.sources?.length) {
    nodes.push(el('p', { className: 'muted small', textContent: 'This answer doesn’t point to a passage in your documents.' }));
  }
  return nodes;
}

function feedbackRow() {
  const row = el('div', { className: 'feedback small' }, el('span', { className: 'muted', textContent: 'Was this right?' }));
  for (const [label, rating] of [['Yes', 1], ['No', -1]]) {
    row.append(el('button', { type: 'button', className: 'text-button small', textContent: label, onclick: async () => {
      const buttons = row.querySelectorAll('button');
      buttons.forEach(b => { b.disabled = true; });
      try {
        await api('/api/feedback', { rating });
        row.replaceChildren(el('span', { className: 'muted', textContent: 'Thanks, noted.' }));
      } catch (error) {
        buttons.forEach(b => { b.disabled = false; });
        toast(error.message);
      }
    } }));
  }
  return row;
}

function addExchange(question, ...body) {
  const exchange = el('article', { className: 'exchange' }, el('h2', { textContent: question }), ...body);
  $('thread').append(exchange);
  updateAskPage();
  return exchange;
}

async function ask(question, retryOf) {
  if (busy) return;
  busy = true;
  $('send').disabled = $('newChat').disabled = true;
  const waiting = el('p', { className: 'muted', textContent: 'Looking through your documents…' });
  let exchange = retryOf;
  if (exchange) exchange.replaceChildren(exchange.firstChild, waiting);
  else exchange = addExchange(question, waiting);
  exchange.scrollIntoView({ block: 'start' });
  try {
    const result = await api('/api/chat', { question, conversation_id: conversationId });
    waiting.replaceWith(...renderResult(result));
  } catch (error) {
    waiting.replaceWith(
      el('p', { className: 'bad', textContent: error.message }),
      error.blocked
        ? el('button', { type: 'button', textContent: 'Edit question', onclick: () => setQuestion(question) })
        : el('button', { type: 'button', textContent: 'Try again', onclick: () => ask(question, exchange) }));
  } finally {
    busy = false;
    $('send').disabled = $('newChat').disabled = false;
  }
}

$('askForm').onsubmit = event => {
  event.preventDefault();
  const question = $('question').value.trim();
  if (busy || !question) return;
  if (question.length < 3) return toast('Write a slightly longer question.');
  setQuestion('');
  ask(question);
};
$('question').oninput = resizeQuestion;
$('question').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('askForm').requestSubmit();
  }
};
$('newChat').onclick = () => {
  startConversation();
  $('thread').replaceChildren();
  updateAskPage();
  loadIntro();
  $('question').focus();
};

async function restoreConversation() {
  if (!conversationId) return startConversation();
  try {
    const { messages } = await api(`/api/conversations/${conversationId}/messages`);
    if ($('thread').childElementCount) return;
    let exchange;
    for (const m of messages) {
      if (m.role === 'user') exchange = addExchange(m.content);
      else exchange?.append(renderAnswer(plainAnswer(m.content)));
    }
    exchange?.scrollIntoView({ block: 'start' });
  } catch { /* Start with an empty page if the old conversation can't be loaded. */ }
}

/* ---------- Documents ---------- */

const STATUS = {
  ready: ['Ready', 'good'],
  processing: ['Reading the file…', 'warn'],
  pending: ['Upload not finished', 'warn'],
  failed: ['Couldn’t be read', 'bad'],
  retired: ['No longer used', 'muted'],
};

async function loadDocuments() {
  try {
    const { documents } = await api('/api/documents');
    if (!documents.length) {
      $('docList').replaceChildren(el('li', { className: 'muted', textContent: 'No documents yet.' }));
      return;
    }
    $('docList').replaceChildren(...documents.map(d => {
      const [label, tone] = STATUS[d.status] || [d.status, 'muted'];
      const row = el('li', {},
        el('span', { className: 'row-main' }, d.title,
          el('span', { className: 'small' }, el('span', { className: tone, textContent: label }), el('span', { className: 'muted', textContent: ` · Added ${formatDate(d.created_at)}` }))));
      if (d.status === 'ready') {
        row.append(el('button', { type: 'button', className: 'text-button', textContent: 'Summarise', ariaLabel: `Summarise ${d.title}`, onclick: () => {
          location.hash = 'ask';
          // Let the page switch first so the new answer can scroll into view.
          setTimeout(() => ask(summaryQuestion(d.title)));
        } }));
      }
      if (d.status === 'failed') {
        row.append(el('button', { type: 'button', className: 'text-button', textContent: 'Try again', ariaLabel: `Try reading ${d.title} again`, onclick: async event => {
          event.target.disabled = true;
          event.target.textContent = 'Reading…';
          try { await api('/api/documents/complete', { document_id: d.id }); }
          catch { toast(`${d.title} still couldn’t be read.`); }
          loadDocuments();
        } }));
      }
      if (d.status !== 'processing' || Date.now() - new Date(d.created_at) > 3600000) {
        row.append(el('button', { type: 'button', className: 'text-button bad', textContent: 'Delete', ariaLabel: `Delete ${d.title}`, onclick: event => removeDocument(d, event.target) }));
      }
      return row;
    }));
  } catch (error) {
    $('docList').replaceChildren(el('li', { className: 'bad', textContent: error.message }));
  }
}

async function removeDocument(doc, button) {
  if (!await askToConfirm('Delete this document?', `${doc.title} will be removed, and Atlas will stop using it in answers.`, 'Delete')) return;
  button.disabled = true;
  button.textContent = 'Deleting…';
  try {
    await api(`/api/documents/${doc.id}`, null, 'DELETE');
    toast(`${doc.title} was deleted.`);
  } catch (error) {
    toast(error.message);
  }
  loadDocuments();
}

async function upload(file) {
  const status = el('span', { className: 'small muted', textContent: 'Waiting…' });
  const row = el('li', {}, el('span', { className: 'row-main' }, file.name, status));
  const fail = message => {
    status.className = 'small bad';
    status.textContent = message;
    row.append(el('button', { type: 'button', className: 'text-button', textContent: 'Dismiss', onclick: () => row.remove() }));
  };
  $('uploads').append(row);

  if (!FILE_TYPES.some(type => file.name.toLowerCase().endsWith(type))) return fail('This file type isn’t supported. Use PDF, Word (.docx), TXT or Markdown.');
  if (file.size > MAX_BYTES) return fail('This file is larger than 10 MB.');
  if (!file.size) return fail('This file is empty.');
  if (file.name.length > 180) return fail('This file name is too long. Shorten it, then add it again.');

  try {
    status.textContent = 'Uploading…';
    const target = await api('/api/documents/uploads', { filename: file.name });
    const sent = await fetch(target.upload_url, { method: 'PUT', headers: target.headers, body: file }).catch(() => null);
    if (!sent?.ok) throw Error('The upload didn’t go through. Check your connection, then add the file again.');
    status.textContent = 'Reading the file… long documents can take a few minutes.';
    try { await api('/api/documents/complete', { document_id: target.document_id }); }
    catch { throw Error('The file was uploaded but couldn’t be read. If it’s a scan, it has no text to search.'); }
    row.remove();
    toast(`${file.name} is ready.`);
  } catch (error) {
    fail(error.message);
  }
  loadDocuments();
}

// One at a time, to stay within the AI service's rate limits.
let uploadQueue = Promise.resolve();
function uploadAll(files) {
  for (const file of files) uploadQueue = uploadQueue.then(() => upload(file));
}
$('file').onchange = event => { uploadAll([...event.target.files]); event.target.value = ''; };
$('drop').ondragover = event => { event.preventDefault(); $('drop').classList.add('over'); };
$('drop').ondragleave = event => { if (!$('drop').contains(event.relatedTarget)) $('drop').classList.remove('over'); };
$('drop').ondrop = event => { event.preventDefault(); $('drop').classList.remove('over'); uploadAll([...event.dataTransfer.files]); };

/* ---------- Approvals ---------- */

function showPending(approvals) {
  const count = approvals.filter(a => a.status === 'pending').length;
  $('pendingCount').textContent = count ? ` (${count})` : '';
}
async function refreshPending() {
  try { showPending((await api('/api/approvals')).approvals); } catch { /* The count is optional. */ }
}

function askToConfirm(title, text, action) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmYes').textContent = action;
  const dialog = $('confirm');
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise(resolve => { dialog.onclose = () => resolve(dialog.returnValue === 'yes'); });
}

async function loadApprovals() {
  const root = $('approvalList');
  try {
    const { approvals } = await api('/api/approvals');
    showPending(approvals);
    const pending = approvals.filter(a => a.status === 'pending');
    const decided = approvals.filter(a => a.status !== 'pending');
    root.replaceChildren(el('h2', { textContent: 'Waiting for you' }));
    if (!pending.length) root.append(el('p', { className: 'muted', textContent: 'Nothing is waiting.' }));
    else root.append(el('ul', { className: 'rows' }, ...pending.map(a => {
      const actions = el('span', { className: 'actions' });
      for (const [label, approve] of [['Reject', false], ['Approve', true]]) {
        actions.append(el('button', { type: 'button', textContent: label, onclick: async () => {
          if (!await askToConfirm(`${label} this request?`, `“${a.question}”`, label)) return;
          try {
            await api(`/api/approvals/${encodeURIComponent(a.id)}/decision`, { approve });
            toast(approve ? 'Approved.' : 'Rejected.');
          } catch (error) { toast(error.message); }
          loadApprovals();
        } }));
      }
      return el('li', {}, el('span', { className: 'row-main' }, a.question, el('span', { className: 'small muted', textContent: `Asked ${formatDate(a.created_at)}` })), actions);
    })));
    if (decided.length) {
      root.append(el('h2', { textContent: 'Decided' }), el('ul', { className: 'rows' }, ...decided.map(a => el('li', {},
        el('span', { className: 'row-main' }, a.question, el('span', { className: 'small muted', textContent: a.reviewed_at ? formatDate(a.reviewed_at) : '' })),
        el('span', { className: a.status === 'approved' ? 'good' : 'bad', textContent: a.status === 'approved' ? 'Approved' : 'Rejected' })))));
    }
  } catch (error) {
    root.replaceChildren(el('p', { className: 'bad', textContent: error.message }));
  }
}

/* ---------- Activity ---------- */

async function loadActivity() {
  const root = $('activityBody');
  try {
    const [metrics, safety] = await Promise.all([api('/api/admin/metrics'), api('/api/admin/guardrails')]);
    const count = (rows, key, value) => rows.find(r => r[key] === value)?.total || 0;
    const table = (title, rows) => [el('h2', { textContent: title }), el('table', {}, el('tbody', {}, ...rows.map(([label, total]) =>
      el('tr', {}, el('th', { scope: 'row', textContent: label }), el('td', { textContent: total })))))];
    const docs = value => count(metrics.documents, 'status', value);
    root.replaceChildren(
      ...table('Documents', [['Ready to search', docs('ready')], ['Still being read', docs('processing')], ['Upload not finished', docs('pending')], ['Couldn’t be read', docs('failed')]]),
      ...table('Your feedback on answers', [['Right', count(metrics.feedback, 'rating', 1)], ['Wrong', count(metrics.feedback, 'rating', -1)]]),
      ...table('Safety filter', [['Questions blocked', count(safety.events, 'action', 'guardrail_input_blocked')], ['Answers blocked', count(safety.events, 'action', 'guardrail_output_blocked')]]));
  } catch (error) {
    root.replaceChildren(el('p', { className: 'bad', textContent: error.message }));
  }
}

/* ---------- Start ---------- */

restoreConversation().finally(() => {
  updateAskPage();
  if (!$('ask').hidden) loadIntro();
});
showPage();
refreshPending();
