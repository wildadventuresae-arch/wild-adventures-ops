/* Marque de l'appli : nom, logo, couleur et numéro WhatsApp viennent des réglages du projet (variables BRAND_*).
   Sans réglage : Wild Adventures. Les textes de l'interface sont écrits pour Wild et adaptés à l'affichage. */
(function () {
  var B = window.BRAND = { name: 'Wild Adventures', short: 'Wild', place: 'Al Badayer', whatsapp: '971563331185', logo: '/logo.png', custom: false };
  var ATTRS = ['placeholder', 'alt', 'title', 'aria-label'];
  window.brandText = function (s) {
    if (!B.custom || typeof s !== 'string' || !/Wild|WILD|Al Badayer/.test(s)) return s;
    return s.replace(/Wild Adventures/g, B.name).replace(/WILD ADVENTURES/g, B.name.toUpperCase())
      .replace(/\bWild\b/g, B.short).replace(/Al Badayer/g, B.place);
  };
  function fixEl(el) {
    for (var i = 0; i < ATTRS.length; i++) { var v = el.getAttribute(ATTRS[i]); if (v) { var n = brandText(v); if (n !== v) el.setAttribute(ATTRS[i], n); } }
    if (el.tagName === 'IMG' && el.getAttribute('src') === '/logo.png') {
      if (B.logo) el.setAttribute('src', B.logo);
      else { var sp = document.createElement('span'); sp.className = 'brandtxt'; sp.textContent = B.name; el.replaceWith(sp); }
    }
  }
  function fix(node) {
    if (node.nodeType === 3) { var t = brandText(node.nodeValue); if (t !== node.nodeValue) node.nodeValue = t; return; }
    if (node.nodeType !== 1 || node.tagName === 'SCRIPT' || node.tagName === 'STYLE') return;
    var imgs = [], w = document.createTreeWalker(node, 5), n = w.currentNode;
    while (n) {
      if (n.nodeType === 3) { var p = n.parentNode && n.parentNode.tagName; if (p !== 'SCRIPT' && p !== 'STYLE') { var x = brandText(n.nodeValue); if (x !== n.nodeValue) n.nodeValue = x; } }
      else if (n.tagName === 'IMG') imgs.push(n); else fixEl(n);
      n = w.nextNode();
    }
    imgs.forEach(fixEl);
  }
  function setLink(rel, href) { var l = document.querySelector('link[rel="' + rel + '"]'); if (l && href) l.setAttribute('href', href); }
  window.applyBrand = function (b) {
    if (!b || !b.custom || B.custom) return;
    Object.assign(B, b);
    document.title = brandText(document.title);
    setLink('manifest', '/api/public-config?manifest=1'); setLink('icon', B.icon); setLink('apple-touch-icon', B.icon);
    if (B.color) {
      var r = document.documentElement.style;
      r.setProperty('--accent', B.color); r.setProperty('--accent-soft', 'color-mix(in srgb, ' + B.color + ' 18%, #fff)');
      var m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', B.color);
    }
    fix(document.body);
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        var m = ms[i];
        if (m.type === 'characterData') fix(m.target);
        else if (m.type === 'attributes') fixEl(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) fix(m.addedNodes[j]);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat('src') });
  };
})();
