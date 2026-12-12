// Behavior of help.html: search, expand / collapse, and opening the topic a link or the address points to.
(function () {
  var root = document.getElementById('help-root');
  var topics = Array.prototype.slice.call(root.querySelectorAll('details.help-topic'));
  var groups = Array.prototype.slice.call(root.querySelectorAll('.help-group'));
  var input = document.getElementById('help-search');
  var count = document.getElementById('help-search-count');
  var empty = document.getElementById('help-empty');
  var navLinks = Array.prototype.slice.call(root.querySelectorAll('.help-nav a'));

  function openAround(el) {
    for (var d = el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
  }

  function goToHash() {
    var id = decodeURIComponent(location.hash.slice(1));
    var el = id && document.getElementById(id);
    if (!el) return;
    openAround(el);
    el.scrollIntoView();
    el.classList.add('help-highlight');
    setTimeout(function () { el.classList.remove('help-highlight'); }, 1800);
  }
  window.addEventListener('hashchange', goToHash);

  function search() {
    var words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    var hits = {};
    var n = 0;
    topics.forEach(function (d) {
      var hit = words.length === 0 || words.every(function (w) { return d.textContent.toLowerCase().indexOf(w) >= 0; });
      d.hidden = !hit;
      if (hit && words.length) { d.open = true; hits[d.id] = true; n++; }
    });
    groups.forEach(function (g) { g.hidden = words.length > 0 && !g.querySelector('details.help-topic:not([hidden])'); });
    navLinks.forEach(function (a) {
      var topic = document.getElementById(a.dataset.topic).closest('details.help-topic');
      a.hidden = words.length > 0 && !hits[topic.id];
    });
    root.classList.toggle('help-searching', words.length > 0);
    count.textContent = words.length ? 'Showing ' + n + ' matching topic' + (n === 1 ? '' : 's') + ': the rest are hidden' : '';
    empty.hidden = !(words.length && n === 0);
  }
  input.addEventListener('input', search);
  input.addEventListener('keydown', function (e) { if (e.key === 'Escape') { input.value = ''; search(); } });

  document.getElementById('expand-all').addEventListener('click', function () { root.querySelectorAll('details').forEach(function (d) { d.open = true; }); });
  document.getElementById('collapse-all').addEventListener('click', function () { root.querySelectorAll('details').forEach(function (d) { d.open = false; }); });

  goToHash();
})();
