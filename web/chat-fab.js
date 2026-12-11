/* Floating "Chat with us" WhatsApp button, shown on every public page. */
(function () {
  if (document.getElementById('st-chat-fab')) return;
  var NUM = '919979991547';
  var css = '#st-chat-fab{position:fixed;right:22px;bottom:22px;z-index:9990;display:grid;place-items:center;width:64px;height:64px;border-radius:50%;background:#FF5B14;color:#16181D;text-decoration:none;border:4px solid #16181D;box-shadow:0 0 0 3px rgba(255,91,20,.35),0 14px 28px -10px rgba(0,0,0,.6);transition:transform .18s,box-shadow .18s;animation:st-fab-in .4s ease-out .6s both}' +
    '#st-chat-fab::before{content:"";position:absolute;inset:-4px;border-radius:50%;border:2px solid #FF5B14;opacity:0;animation:st-fab-ring 2.4s ease-out 1.2s infinite;pointer-events:none}' +
    '#st-chat-fab svg{width:30px;height:30px}' +
    '#st-chat-fab i{position:absolute;top:-3px;right:-3px;width:17px;height:17px;border-radius:50%;background:#2BD46A;border:3px solid #fff}' +
    '#st-chat-fab span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}' +
    '@media(hover:hover){#st-chat-fab:hover{transform:translateY(-3px) scale(1.04);box-shadow:0 0 0 4px rgba(255,91,20,.45),0 18px 32px -10px rgba(0,0,0,.65)}}' +
    '#st-chat-fab:focus-visible{outline:3px solid #FF5B14;outline-offset:4px}' +
    '@keyframes st-fab-in{from{opacity:0;transform:translateY(16px) scale(.9)}to{opacity:1;transform:none}}' +
    '@keyframes st-fab-ring{from{opacity:.7;transform:scale(1)}to{opacity:0;transform:scale(1.45)}}' +
    '@media(max-width:600px){#st-chat-fab{right:14px;bottom:14px;width:56px;height:56px}#st-chat-fab svg{width:26px;height:26px}}' +
    '@media print{#st-chat-fab{display:none}}' +
    '@media(prefers-reduced-motion:reduce){#st-chat-fab,#st-chat-fab::before{animation:none;transition:none}}';
  var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
  var a = document.createElement('a');
  a.id = 'st-chat-fab';
  a.href = 'https://wa.me/' + NUM + '?text=' + encodeURIComponent('Hello, I want to know more about Seller Tools India.');
  a.target = '_blank'; a.rel = 'noopener';
  a.setAttribute('aria-label', 'Chat with us on WhatsApp');
  a.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" d="M16 5.5c-6.4 0-11 4.2-11 9.6 0 2.9 1.4 5.5 3.6 7.2L7.8 27l5.2-2.6c1 .2 2 .3 3 .3 6.4 0 11-4.2 11-9.6S22.4 5.5 16 5.5Z"/><circle fill="currentColor" cx="11" cy="15.2" r="1.7"/><circle fill="currentColor" cx="16" cy="15.2" r="1.7"/><circle fill="currentColor" cx="21" cy="15.2" r="1.7"/></svg><i aria-hidden="true"></i><span>Chat with us</span>';
  document.body.appendChild(a);
})();
