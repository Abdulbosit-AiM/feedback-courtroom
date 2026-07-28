import { TrialWorkflow, type Env } from './trial-workflow';

export { TrialWorkflow };

function parseCSV(content: string): Array<{text: string, source: string}> {
  const lines = content.split('\n').filter(l => l.trim());
  if (lines.length === 0) return [];
  
  const hasHeader = lines[0].toLowerCase().includes('cluster') || lines[0].toLowerCase().includes('feedback');
  const dataLines = hasHeader ? lines.slice(1) : lines;
  
  return dataLines.map(line => {
    const parts: string[] = [];
    let current = '';
    let inQuotes = false;
    
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        parts.push(current);
        current = '';
      } else {
        current += char;
      }
    }
    parts.push(current);
    
    if (parts.length >= 4) {
      return {
        text: parts[3].trim(),
        source: parts[2].trim() || 'csv'
      };
    } else if (parts.length >= 2) {
      return {
        text: parts[1].trim(),
        source: parts[0].trim() || 'csv'
      };
    } else {
      return {
        text: parts[0].trim(),
        source: 'csv'
      };
    }
  }).filter(item => item.text && item.text.length > 0);
}

// Both /delete-feedback and /run-trial take a list of row IDs from the browser.
// Anything that isn't a whole number is dropped rather than reaching a bind().
async function readIds(request: Request): Promise<number[]> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return [];
  }

  const ids = (body as { ids?: unknown })?.ids;
  if (!Array.isArray(ids)) return [];

  return ids
    .map((id) => (typeof id === 'number' ? id : Number(id)))
    .filter((id) => Number.isInteger(id));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/' && request.method === 'GET') {
      return new Response(getHTML(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    if (url.pathname === '/submit-feedback' && request.method === 'POST') {
      const formData = await request.formData();
      const text = formData.get('feedback');
      const file = formData.get('file') as File;
      const source = formData.get('source') || 'manual';
      
      if (file && file.size > 0) {
        const content = await file.text();
        let feedbackItems: Array<{text: string, source: string}> = [];
        
        if (file.name.endsWith('.json')) {
          try {
            const json = JSON.parse(content);
            const items = Array.isArray(json) ? json : (json.feedback || json.items || []);
            feedbackItems = items.map((item: any) => ({
              text: typeof item === 'string' ? item : (item.text || item.message || item.feedback || JSON.stringify(item)),
              source: typeof item === 'object' && item.source ? item.source : (source as string || file.name)
            }));
          } catch (e) {
            feedbackItems = [{text: content, source: file.name}];
          }
        } else if (file.name.endsWith('.csv')) {
          feedbackItems = parseCSV(content);
        } else {
          feedbackItems = content.split('\n')
            .filter(l => l.trim())
            .map(text => ({text, source: file.name}));
        }
        
        for (const item of feedbackItems) {
          if (item.text) {
            await env.DB.prepare(
              'INSERT INTO feedback_items (text, source) VALUES (?, ?)'
            ).bind(item.text, item.source).run();
          }
        }
      } else if (text) {
        await env.DB.prepare(
          'INSERT INTO feedback_items (text, source) VALUES (?, ?)'
        ).bind(text, source).run();
      }
      
      return Response.redirect(url.origin, 303);
    }

    if (url.pathname === '/delete-feedback' && request.method === 'POST') {
      const ids = await readIds(request);

      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',');
        await env.DB.prepare(
          `DELETE FROM feedback_items WHERE id IN (${placeholders})`
        ).bind(...ids).run();
      }
      
      return Response.json({ success: true });
    }

    if (url.pathname === '/clear-all-feedback' && request.method === 'POST') {
      await env.DB.prepare('DELETE FROM feedback_items').run();
      return Response.json({ success: true });
    }

    if (url.pathname === '/run-trial' && request.method === 'POST') {
      // No selection means try everything; the workflow caps the evidence.
      const ids = await readIds(request);
      const instance = await env.TRIAL_WORKFLOW.create({ params: { ids } });
      return Response.json({ 
        status: 'Trial initiated',
        instanceId: instance.id 
      });
    }

    if (url.pathname === '/trial-status' && request.method === 'GET') {
      const id = url.searchParams.get('id');
      if (!id) {
        return Response.json({ error: 'Missing id parameter' }, { status: 400 });
      }

      let instance;
      try {
        instance = await env.TRIAL_WORKFLOW.get(id);
      } catch {
        return Response.json({ error: 'Unknown trial instance' }, { status: 404 });
      }

      const { status, output, error } = await instance.status();
      return Response.json({ status, output, error });
    }

    if (url.pathname === '/verdict' && request.method === 'GET') {
      const result = await env.DB.prepare(
        'SELECT * FROM verdicts ORDER BY created_at DESC LIMIT 1'
      ).first();
      return Response.json(result || { message: 'No verdicts yet' });
    }

    if (url.pathname === '/verdicts' && request.method === 'GET') {
      const result = await env.DB.prepare(
        'SELECT * FROM verdicts ORDER BY created_at DESC'
      ).all();
      return Response.json(result.results);
    }

    if (url.pathname === '/feedback' && request.method === 'GET') {
      const result = await env.DB.prepare(
        'SELECT * FROM feedback_items'
      ).all();
      return Response.json(result.results);
    }

    return new Response('Not Found', { status: 404 });
  }
};

function getHTML() {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Feedback Courtroom</title>
  <style>
    * { box-sizing: border-box; }
    body { 
      font-family: 'Courier New', monospace; 
      max-width: 1200px; 
      margin: 40px auto; 
      padding: 20px;
      background: #f5f5f5;
    }
    h1 { text-align: center; border-bottom: 3px solid #000; padding-bottom: 10px; }
    .courtroom { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin: 30px 0; }
    .side { border: 3px solid #000; padding: 20px; background: white; min-height: 300px; word-wrap: break-word; overflow-wrap: break-word; }
    .prosecution { border-color: #dc2626; }
    .defense { border-color: #2563eb; }
    .verdict { border: 3px solid #000; padding: 20px; background: #fef3c7; margin: 20px 0; word-wrap: break-word; }
    button { 
      background: #000; 
      color: white; 
      border: none; 
      padding: 15px 30px; 
      font-size: 16px; 
      cursor: pointer;
      font-family: 'Courier New', monospace;
      margin: 5px;
    }
    button:hover { background: #333; }
    button.danger { background: #dc2626; }
    button.danger:hover { background: #b91c1c; }
    button:disabled { background: #999; cursor: not-allowed; }
    .feedback-list { background: white; border: 2px solid #000; padding: 20px; margin: 20px 0; }
    .feedback-item { 
      margin: 10px 0; 
      padding: 10px; 
      border-left: 3px solid #666;
      display: flex;
      gap: 10px;
      align-items: start;
    }
    .feedback-text {
      flex: 1;
      word-wrap: break-word;
      overflow-wrap: break-word;
    }
    .feedback-text.collapsed {
      max-height: 80px;
      overflow: hidden;
      position: relative;
    }
    .feedback-text.collapsed::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 0;
      right: 0;
      height: 30px;
      background: linear-gradient(transparent, white);
    }
    .expand-btn {
      background: #666;
      color: white;
      border: none;
      padding: 5px 10px;
      font-size: 12px;
      cursor: pointer;
      margin: 5px 0 0 0;
      font-family: 'Courier New', monospace;
    }
    .expand-btn:hover { background: #444; }
    .label { font-weight: bold; text-transform: uppercase; margin-bottom: 10px; }
    #status { text-align: center; font-style: italic; margin: 20px 0; }
    textarea { 
      width: 100%; 
      min-height: 100px; 
      font-family: 'Courier New', monospace; 
      padding: 10px;
      border: 2px solid #000;
      margin: 10px 0;
    }
    input[type="text"], input[type="file"] {
      width: 100%;
      padding: 10px;
      font-family: 'Courier New', monospace;
      border: 2px solid #000;
      margin: 10px 0;
    }
    input[type="checkbox"] {
      width: 20px;
      height: 20px;
      cursor: pointer;
      flex-shrink: 0;
    }
    select {
      padding: 10px;
      font-family: 'Courier New', monospace;
      border: 2px solid #000;
      background: white;
      margin: 5px;
    }
    form { margin: 20px 0; }
    .or-divider { 
      text-align: center; 
      margin: 15px 0; 
      font-weight: bold;
      color: #666;
    }
    .management-bar {
      display: flex;
      gap: 10px;
      margin: 10px 0;
      flex-wrap: wrap;
      align-items: center;
    }
    .pagination {
      display: flex;
      gap: 10px;
      margin: 15px 0;
      align-items: center;
      justify-content: center;
    }
    .verdict-history-item {
      border: 2px solid #000;
      padding: 15px;
      margin: 10px 0;
      background: white;
    }
    .verdict-timestamp {
      font-size: 12px;
      color: #666;
      margin-bottom: 10px;
    }
    .hidden { display: none; }
  </style>
</head>
<body>
  <h1>THE FEEDBACK COURTROOM</h1>
  
  <div class="feedback-list">
    <div class="label">Submit Feedback</div>
    <form action="/submit-feedback" method="POST" enctype="multipart/form-data">
      <textarea name="feedback" placeholder="Paste individual feedback text here..."></textarea>
      
      <div class="or-divider">-- OR --</div>
      
      <input type="file" name="file" accept=".txt,.csv,.json" />
      <div style="font-size: 12px; color: #666; margin: 5px 0;">
        Upload CSV, JSON, or TXT file with multiple feedback items
      </div>
      
      <input type="text" name="source" placeholder="Source (optional - will use filename if uploading file)" />
      <button type="submit">Add to Evidence</button>
    </form>
  </div>

  <div class="feedback-list">
    <div class="label">Current Evidence Cluster (<span id="item-count">0</span> items<span id="selection-count"></span>)</div>
    <div class="management-bar">
      <button onclick="selectAll()">Select All</button>
      <button onclick="deselectAll()">Deselect All</button>
      <button class="danger" onclick="deleteSelected()">Delete Selected</button>
      <button class="danger" onclick="clearAll()">Clear All</button>
      <span style="margin-left: auto;">
        Items per page:
        <select id="page-size" onchange="changePageSize()">
          <option value="3">3</option>
          <option value="5" selected>5</option>
          <option value="10">10</option>
          <option value="25">25</option>
        </select>
      </span>
    </div>
    
    <div id="feedback-items">Loading...</div>
    
    <div class="pagination">
      <button onclick="prevPage()" id="prev-btn">Previous</button>
      <span id="page-info">Page 1 of 1</span>
      <button onclick="nextPage()" id="next-btn">Next</button>
    </div>
  </div>

  <button onclick="runTrial()" style="display: block; margin: 20px auto;">CONVENE TRIAL</button>
  
  <div id="status"></div>

  <div class="courtroom">
    <div class="side prosecution">
      <div class="label" style="color: #dc2626;">Prosecution</div>
      <div id="prosecution-arg">Awaiting trial...</div>
    </div>
    <div class="side defense">
      <div class="label" style="color: #2563eb;">Defense</div>
      <div id="defense-arg">Awaiting trial...</div>
    </div>
  </div>

  <div class="verdict">
    <div class="label">Latest Verdict</div>
    <div id="verdict-text">No verdict rendered</div>
  </div>

  <div class="feedback-list">
    <div class="label" style="cursor: pointer;" onclick="toggleHistory()">
      Verdict History <span id="history-toggle">[Show]</span>
    </div>
    <div id="verdict-history" class="hidden">Loading...</div>
  </div>

  <script>
    let feedbackData = [];
    let currentPage = 1;
    let pageSize = 5;

    // Checkboxes only exist for the current page and are destroyed on every
    // re-render, so the DOM can't be the source of truth - a selection made on
    // page 1 has to survive a trip to page 3 and back.
    const selectedIds = new Set();

    async function loadFeedback() {
      const res = await fetch('/feedback');
      feedbackData = await res.json();

      // Drop selections for rows that no longer exist (deleted here or elsewhere).
      const live = new Set(feedbackData.map(item => item.id));
      for (const id of selectedIds) {
        if (!live.has(id)) selectedIds.delete(id);
      }

      renderFeedback();
    }

    function changePageSize() {
      pageSize = parseInt(document.getElementById('page-size').value);
      currentPage = 1;
      renderFeedback();
    }

    function prevPage() {
      if (currentPage > 1) {
        currentPage--;
        renderFeedback();
      }
    }

    function nextPage() {
      const totalPages = Math.ceil(feedbackData.length / pageSize);
      if (currentPage < totalPages) {
        currentPage++;
        renderFeedback();
      }
    }

    function renderFeedback() {
      const container = document.getElementById('feedback-items');
      const countEl = document.getElementById('item-count');
      const pageInfo = document.getElementById('page-info');
      const prevBtn = document.getElementById('prev-btn');
      const nextBtn = document.getElementById('next-btn');
      
      countEl.textContent = feedbackData.length;
      updateSelectionCount();

      if (feedbackData.length === 0) {
        container.innerHTML = '<div>No feedback submitted yet</div>';
        pageInfo.textContent = 'Page 0 of 0';
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        return;
      }
      
      const totalPages = Math.ceil(feedbackData.length / pageSize);
      const startIdx = (currentPage - 1) * pageSize;
      const endIdx = Math.min(startIdx + pageSize, feedbackData.length);
      const pageData = feedbackData.slice(startIdx, endIdx);
      
      pageInfo.textContent = \`Page \${currentPage} of \${totalPages}\`;
      prevBtn.disabled = currentPage === 1;
      nextBtn.disabled = currentPage === totalPages;
      
      container.innerHTML = pageData.map(item => {
        const needsExpand = item.text.length > 300;
        return \`
          <div class="feedback-item">
            <input type="checkbox" class="feedback-checkbox" data-id="\${item.id}"
                   \${selectedIds.has(item.id) ? 'checked' : ''}
                   onchange="toggleSelection(\${item.id}, this.checked)">
            <div style="flex: 1;">
              <div class="feedback-text \${needsExpand ? 'collapsed' : ''}" id="text-\${item.id}">
                "\${item.text}" <br><i>Source: \${item.source}</i>
              </div>
              \${needsExpand ? \`<button class="expand-btn" onclick="toggleExpand(\${item.id})">Expand</button>\` : ''}
            </div>
          </div>
        \`;
      }).join('');
    }

    function toggleExpand(id) {
      const el = document.getElementById(\`text-\${id}\`);
      const btn = event.target;
      el.classList.toggle('collapsed');
      btn.textContent = el.classList.contains('collapsed') ? 'Expand' : 'Collapse';
    }

    // Updated in place rather than by re-rendering, so ticking a box doesn't
    // collapse whatever the reader had expanded.
    function updateSelectionCount() {
      document.getElementById('selection-count').textContent =
        selectedIds.size > 0 ? \`, \${selectedIds.size} selected\` : '';
    }

    function toggleSelection(id, checked) {
      if (checked) {
        selectedIds.add(id);
      } else {
        selectedIds.delete(id);
      }
      updateSelectionCount();
    }

    // Select All means all of it, not just the page you happen to be looking at.
    function selectAll() {
      feedbackData.forEach(item => selectedIds.add(item.id));
      document.querySelectorAll('.feedback-checkbox').forEach(cb => cb.checked = true);
      updateSelectionCount();
    }

    function deselectAll() {
      selectedIds.clear();
      document.querySelectorAll('.feedback-checkbox').forEach(cb => cb.checked = false);
      updateSelectionCount();
    }

    async function deleteSelected() {
      const selected = [...selectedIds];

      if (selected.length === 0) {
        alert('No items selected');
        return;
      }
      
      if (!confirm(\`Delete \${selected.length} item(s)?\`)) return;
      
      await fetch('/delete-feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selected })
      });
      
      await loadFeedback();
    }

    async function clearAll() {
      if (!confirm('Clear ALL feedback items?')) return;

      await fetch('/clear-all-feedback', { method: 'POST' });
      selectedIds.clear();
      currentPage = 1;
      await loadFeedback();
    }

    const TERMINAL_FAILURES = ['errored', 'terminated'];

    // How many items the last trial was asked to judge, so the status line can
    // say when the workflow's cap meant it judged fewer.
    let requestedItemCount = 0;

    async function runTrial() {
      const statusEl = document.getElementById('status');

      if (feedbackData.length === 0) {
        statusEl.textContent = 'Nothing to try - submit some feedback first';
        return;
      }

      // Tick nothing and the whole cluster goes on trial; a selection narrows it.
      const ids = [...selectedIds];
      requestedItemCount = ids.length || feedbackData.length;

      statusEl.textContent = 'Convening trial...';
      document.getElementById('prosecution-arg').textContent = 'Preparing arguments...';
      document.getElementById('defense-arg').textContent = 'Preparing arguments...';
      document.getElementById('verdict-text').textContent = 'Deliberating...';

      const started = await fetch('/run-trial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids })
      }).then(r => r.json());
      if (!started.instanceId) {
        statusEl.textContent = 'Could not start the trial';
        return;
      }

      // Poll this specific instance. Reading the newest verdict row instead would
      // return the previous trial's result while this one is still arguing.
      let attempts = 0;
      let lastStatus = 'queued';
      const pollInterval = setInterval(async () => {
        attempts++;
        const res = await fetch(\`/trial-status?id=\${encodeURIComponent(started.instanceId)}\`);
        const data = await res.json();
        lastStatus = data.status || lastStatus;

        if (data.status === 'complete') {
          clearInterval(pollInterval);
          await renderTrialResult(data.output);
        } else if (TERMINAL_FAILURES.includes(data.status)) {
          clearInterval(pollInterval);
          const detail = data.error && data.error.message ? data.error.message : 'no details available';
          statusEl.textContent = \`Trial \${data.status}: \${detail}\`;
        } else if (attempts > 30) {
          clearInterval(pollInterval);
          statusEl.textContent = \`Gave up waiting - trial still \${lastStatus}\`;
        } else {
          statusEl.textContent = \`Trial in session (\${lastStatus})...\`;
        }
      }, 2000);
    }

    // Say what was actually judged. A cap that quietly drops evidence is the same
    // bug as the old hardcoded limit, so when it bites it has to be visible.
    function trialSummary(result) {
      if (typeof result.itemCount !== 'number') return 'Trial complete';
      if (result.truncated && requestedItemCount > result.itemCount) {
        return \`Trial complete - judged \${result.itemCount} of \${requestedItemCount} items (capped)\`;
      }
      return \`Trial complete - judged \${result.itemCount} item\${result.itemCount === 1 ? '' : 's'}\`;
    }

    async function renderTrialResult(output) {
      // The workflow returns {prosecution, defense, verdict}. If the runtime didn't
      // surface it, the instance is done writing, so the newest verdict is this one.
      const result = output && output.verdict
        ? output
        : await fetch('/verdict').then(r => r.json());

      document.getElementById('status').textContent = trialSummary(result);
      document.getElementById('prosecution-arg').textContent = result.prosecution;
      document.getElementById('defense-arg').textContent = result.defense;
      document.getElementById('verdict-text').textContent = result.verdict;
      await loadVerdictHistory();
    }

    async function loadVerdictHistory() {
      const res = await fetch('/verdicts');
      const verdicts = await res.json();
      const container = document.getElementById('verdict-history');
      
      if (verdicts.length === 0) {
        container.innerHTML = '<div>No verdict history</div>';
        return;
      }
      
      container.innerHTML = verdicts.map(v => \`
        <div class="verdict-history-item">
          <div class="verdict-timestamp">\${new Date(v.created_at).toLocaleString()}</div>
          <div><strong>Verdict:</strong> \${v.verdict}</div>
        </div>
      \`).join('');
    }

    function toggleHistory() {
      const el = document.getElementById('verdict-history');
      const toggle = document.getElementById('history-toggle');
      if (el.classList.contains('hidden')) {
        el.classList.remove('hidden');
        toggle.textContent = '[Hide]';
        loadVerdictHistory();
      } else {
        el.classList.add('hidden');
        toggle.textContent = '[Show]';
      }
    }

    loadFeedback();
  </script>
</body>
</html>`;
}
