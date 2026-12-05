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
      if (!response.ok || !data || Object.keys(data).length !== 1 || !['active','invalid'].includes(data.status)) throw new Error('Unavailable');
      status.textContent = data.status === 'active' ? 'Active fictional badge.' : 'Invalid badge link.';
    } catch { if (current === sequence) status.textContent = 'Status unavailable.'; }
  }
  document.querySelector('#recheck').addEventListener('click', check);
  addEventListener('hashchange', check);
  addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); else { ++sequence; status.textContent = 'Status unavailable. Check again.'; } });
})();
