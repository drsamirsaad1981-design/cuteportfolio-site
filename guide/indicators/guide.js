(function () {
  var d = document, L = d.documentElement.lang === 'ar' ? 'ar' : 'en', Z = {"ar": ["خوف شديد", "خوف", "محايد", "طمع", "طمع شديد"], "en": ["Extreme Fear", "Fear", "Neutral", "Greed", "Extreme Greed"]}[L], LV = {"ar": ["موسم البيتكوين", "يميل للبيتكوين", "يميل للعملات البديلة", "موسم العملات البديلة"], "en": ["Bitcoin Season", "Leaning Bitcoin", "Leaning Altcoins", "Altcoin Season"]}[L], RG = {"ar": ["تحت −20%", "بين −5% و−20%", "فوق −5%"], "en": ["below −20%", "between −5% and −20%", "above −5%"]}[L], PO = {"ar": ["لا منشور", "منشور"], "en": ["No post", "A post"]}[L], KEY = 'cp-guide-tab';
  var all = function (q, e) { return [].slice.call((e || d).querySelectorAll(q)); }, M = '\u2212';
  d.documentElement.classList.add('jsx');
  // opened inside the app (samsam-hints.js → CPGuideSheet): the app's own bar has the way back, so the page's links out of the
  // guide's head go; the guide's pages replace each other (one Back closes the sheet), and an app page opens in the app itself
  var P = null; try { if (parent !== window && parent.CPGuideSheet) P = parent.CPGuideSheet; } catch (_) {}
  if (P) {
    d.documentElement.classList.add('inapp');
    d.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href]'); if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (a.origin !== location.origin) { a.target = '_blank'; a.rel = 'noopener'; return; }
      e.preventDefault();
      if (/\/guide\/indicators\//.test(a.pathname)) location.replace(a.href);
      else if (/\/(welcome|guide|links)\//.test(a.pathname)) window.open(a.href, '_blank', 'noopener');
      else P.go(a.href);
    });
    d.addEventListener('keydown', function (e) { if (e.key === 'Escape') P.close(); });
  }
  // the two tabs: the choice holds for every section and page
  function tab(i, keep) {
    all('[role=tab]').forEach(function (b) { var k = +b.id.slice(-1), on = k === i; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; var p = d.getElementById(b.getAttribute('aria-controls')); p.classList.toggle('open', on); p.classList.toggle('off', !on); });
    if (keep) try { localStorage.setItem(KEY, i); } catch (_) {}
  }
  all('[role=tab]').forEach(function (b) {
    var i = +b.id.slice(-1);
    var go = function (k, focus) { var y = b.getBoundingClientRect().top; tab(k, true); scrollBy(0, b.getBoundingClientRect().top - y); if (focus) d.getElementById(b.id.slice(0, -1) + k).focus(); };
    b.addEventListener('click', function () { go(i); });
    b.addEventListener('keydown', function (e) { if (!/^(Arrow(Left|Right)|Home|End)$/.test(e.key)) return; e.preventDefault(); go(e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i, true); });
  });
  var was = null; try { was = localStorage.getItem(KEY); } catch (_) {}
  tab(was === '1' ? 1 : 0);
  // the other language opens at the same section
  all('.lg').forEach(function (a) { a.addEventListener('click', function () { if (location.hash) a.href = a.getAttribute('href').split('#')[0] + location.hash; }); });
  // the drawings: made-up numbers the reader can move
  var pct = function (x) { return (x < 0 ? M : x > 0 ? '+' : '') + Math.abs(x) + '%'; };
  var iso = function (s) { return L === 'ar' ? s.replace(/[\u2212+]?\d+%/g, '\u2066$&\u2069') : s; };
  all('input[type=range]').forEach(function (r) {
    var f = r.closest('figure'), B = r.closest('.lv') || f, v = B.querySelector('.v bdi') || B.querySelector('.v'), z = B.querySelector('.z'), g = r.getAttribute('data-g');
    r.addEventListener('input', function () {
      var x = +r.value, s = x, w;
      if (g === 'gauge') { var i = x <= 24 ? 0 : x <= 44 ? 1 : x <= 55 ? 2 : x <= 75 ? 3 : 4, a = (150 + 2.4 * x) * Math.PI / 180, t = f.querySelector('.th'); w = Z[i]; z.className = 'z z' + i; t.setAttribute('cx', 66 + 54 * Math.cos(a)); t.setAttribute('cy', 66 + 54 * Math.sin(a)); }
      if (g === 'alt') { var k = x >= 75 ? 3 : x >= 50 ? 2 : x > 25 ? 1 : 0; w = LV[k]; all('.dots i', f).forEach(function (e, j) { e.className = j < x ? 'on' : ''; }); f.style.setProperty('--dot', ['#4f9fe0', '#9aaa91', '#e8a03f', '#ee8a3c'][k]); }
      if (g === 'sig') { s = pct(x - 100); w = iso(RG[x < 80 ? 0 : x <= 95 ? 1 : 2]); f.querySelector('.pr bdi').textContent = '$' + x; }
      if (g === 'rad') { s = pct(x); w = PO[Math.abs(x) >= 5 ? 1 : 0]; }
      if (g === 'lv') {   // a level by its upper edge: [[up to, words], …]; the number in the drawing's own format
        var lo = +r.min, hi = +r.max, F = r.getAttribute('data-f'), D = +r.getAttribute('data-d'), T = JSON.parse(r.getAttribute('data-lv')), t2 = Math.abs(x).toFixed(D), j = 0;
        while (j < T.length - 1 && x > T[j][0] + 1e-9) j++;
        w = iso(T[j][1]); s = (+t2 ? x < 0 ? M : F[0] === '+' ? '+' : '' : '') + F.replace(/^\+/, '').replace('#', t2);
        var b = r.closest('.lv'); b.style.setProperty('--x', (x - lo) / (hi - lo)); b.setAttribute('data-sg', x < 0 ? 'neg' : 'pos');
        all('[data-n]', b).forEach(function (e) { e.className = +e.getAttribute('data-n') === x ? 'on' : ''; });
        var oz = f.querySelector('.oz'); if (oz) { oz.textContent = (x / 31.1035).toFixed(2); f.querySelector('.us').textContent = '$' + (Math.round(x / 31.1035 * 3110 / 10) * 10).toLocaleString('en-US'); }
      }
      v.textContent = s; z.textContent = w; r.setAttribute('aria-valuetext', s + ': ' + w);
    });
  });
})();
