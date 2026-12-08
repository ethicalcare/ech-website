(() => {
  const status = document.querySelector('#status');
  let sequence = 0;
  async function check() {
    const current = ++sequence;
    status.textContent = 'Checking current status…';
    const token = location.hash.slice(1);
    if (!/^[0-9a-f]{64}$/.test(token)) { status.textContent = 'Invalid badge link.'; return; }
    try {
      const response = await fetch('/api/fictional-badge-status', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token}), cache:'no-store', redirect:'error', signal:AbortSignal.timeout(10000)});
      const data = await response.json();
      if (current !== sequence) return;
      if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Unavailable');
      const keys = Object.keys(data);
      if (keys.length === 1 && data.status === 'invalid') status.textContent = 'Invalid badge link.';
      else if (keys.length === 1 && data.status === 'active') status.textContent = 'Active badge. Name verification unavailable.';
      else if (keys.length === 2 && data.status === 'active' && typeof data.name === 'string' && data.name.trim().length > 0 && data.name.length <= 160 && !/[\x00-\x1f\x7f@]/.test(data.name)) status.textContent = 'Verified — ' + data.name;
      else throw new Error('Unavailable');
    } catch { if (current === sequence) status.textContent = 'Status unavailable.'; }
  }
  document.querySelector('#recheck').addEventListener('click', check);
  addEventListener('hashchange', check);
  addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); else { ++sequence; status.textContent = 'Status unavailable. Check again.'; } });
})();
