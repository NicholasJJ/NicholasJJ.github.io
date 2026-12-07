/* ---------------------------------------------------------------------------
   sokobandl — the daily sokoban shell.

   The puzzle generator publishes ./index.json (a manifest of days) and one
   sealed, self-contained page per day under ./levels/. This script:

     1. reads the manifest and picks a day: today's (or the latest before
        it), or ?d=YYYY-MM-DD. Only days up to today are *listed* (archive,
        prev/next); a typed ?d= link to a later day still loads, which is fine
        for a puzzle;
     2. shows that day's page in the iframe with ?embed=1 and sizes the frame
        from the page's own `size` messages;
     3. listens to the page (postMessage, source 'sokoban-player') for the
        timer and the result, and drives it (source 'sokoban-player-host')
        from the undo/reset buttons and forwarded keys;
     4. keeps per-day progress in localStorage under 'sokobandl:<date>'.

   The protocol is documented in sokobandl/README.md and must not change; the
   look is ours (assets/sokobandl.css).
   --------------------------------------------------------------------------- */
(function () {
	'use strict';

	var PLAYER = 'sokoban-player';
	var HOST = 'sokoban-player-host';
	var STORE = 'sokobandl:';

	var $ = function (id) { return document.getElementById(id); };
	var pad = function (n) { return String(n).padStart(2, '0'); };
	var localDate = function (d) {
		return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
	};
	var today = localDate(new Date());

	function fmt(ms) {
		var s = Math.floor(ms / 1000);
		var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
		return (h ? h + ':' + pad(m) : m) + ':' + pad(s % 60);
	}
	function prettyDate(iso) {
		// Noon avoids the day shifting under a timezone offset.
		var d = new Date(iso + 'T12:00:00');
		return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
	}
	// "Oct 20": the day links' short form (the year is clear from context).
	function navDate(iso) {
		return new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}
	function summary(day) {
		var s = day.w + '×' + day.h + ', ' + day.boxes + (day.boxes === 1 ? ' crate' : ' crates');
		if (day.mechanics && day.mechanics.length) s += ' · ' + day.mechanics.join(', ');
		return s;
	}

	function loadRecord(date) {
		try { return JSON.parse(localStorage.getItem(STORE + date) || 'null') || {}; }
		catch (e) { return {}; }
	}
	function saveRecord(date, rec) {
		try { localStorage.setItem(STORE + date, JSON.stringify(rec)); } catch (e) { /* private mode etc. */ }
	}

	// The editable strings (assets/sokobandl-text.js); tolerate it missing.
	var TEXT = window.SOKOBANDL_TEXT || {};
	function pick(list) {
		return (list && list.length) ? list[Math.floor(Math.random() * list.length)] : '';
	}
	// "m:ss" or "h:mm:ss" -> milliseconds; anything unparsable -> null.
	function parseClock(str) {
		if (str == null) return null;
		var parts = String(str).trim().split(':').map(Number);
		if (!parts.length || parts.some(isNaN)) return null;
		var s = 0;
		parts.forEach(function (n) { s = s * 60 + n; });
		return s * 1000;
	}
	// The tail for a solve of `elapsedMs`: the first tier in TEXT.results whose
	// [from, until) range contains it, or '' if none does.
	function resultTail(elapsedMs) {
		var tiers = TEXT.results || [];
		for (var i = 0; i < tiers.length; i++) {
			var from = parseClock(tiers[i].from), until = parseClock(tiers[i].until);
			if (from != null && elapsedMs < from) continue;
			if (until != null && elapsedMs >= until) continue;
			return pick(tiers[i].text);
		}
		return '';
	}

	function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
	// "34 moves, 2 restarts, 5 undos": zero counts are left out, and so are
	// counts a record doesn't have (solves from before they were tracked).
	function resultDetail(r) {
		var parts = [plural(r.moves, 'move')];
		if (r.restarts) parts.push(plural(r.restarts, 'restart'));
		if (r.totalUndos) parts.push(plural(r.totalUndos, 'undo'));
		return parts.join(', ');
	}

	// The level bar inside a puzzle page shows each level's internal name
	// (handy for development, not meant for players). Relabel its buttons
	// "1. Tutorial", "2. Daily Puzzle" and so on. Tutorial levels are always
	// the first `tutorials` indices of a page. The page builds the buttons
	// once and never rewrites their text, so doing this once per load is
	// enough; it is idempotent, so calling it again is harmless.
	function relabelLevelBar(doc, tutorials) {
		try {
			var bar = doc && doc.getElementById('levelbar');
			if (!bar) return;
			var buttons = bar.querySelectorAll('button');
			buttons.forEach(function (b, i) {
				var label = i < tutorials ? (tutorials > 1 ? 'Tutorial ' + (i + 1) : 'Tutorial') : 'Daily Puzzle';
				b.textContent = (i + 1) + '. ' + label;
			});
		} catch (e) { /* cross-origin guard */ }
	}

	function dayLink(date) { return '?d=' + date; }
	function shareLink(date) { return location.origin + location.pathname + dayLink(date); }

	function el(tag, cls, text) {
		var n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	}

	// ---- views -------------------------------------------------------------

	function showEmpty(text) {
		$('sokEmpty').textContent = text;
		$('sokEmpty').hidden = false;
	}

	// `listed` is always the released days only (date <= today), oldest first.
	function showArchive(listed) {
		document.title = 'sokobandl · archive';
		$('sokDate').textContent = listed.length ? 'every puzzle so far' : 'no puzzles yet';
		var nav = $('sokNav');
		var latest = el('a', null, '← back to today');
		latest.href = './';
		nav.appendChild(latest);

		var list = $('sokArchive');
		listed.slice().reverse().forEach(function (day) {
			var rec = loadRecord(day.date);
			var li = el('li');
			var a = el('a');
			a.href = dayLink(day.date);
			if (rec.finishedAt) a.classList.add('is-done');
			a.appendChild(el('span', 'sok-arch-date', day.date));
			var meta = summary(day);
			if (rec.finishedAt) meta += ' · ✓ ' + fmt(rec.elapsedMs) + ', ' + resultDetail(rec);
			a.appendChild(el('span', 'sok-arch-meta', meta));
			li.appendChild(a);
			list.appendChild(li);
		});
		list.hidden = false;
	}

	// Credits for the mechanic a day introduces, straight from the manifest:
	// the generator decides which days carry them (the week a mechanic first
	// appears). Missing or empty means nothing is shown. One line per credit,
	// with the optional note under it. Built with textContent, and only
	// http(s) links are made clickable.
	function showCredits(day) {
		var credits = Array.isArray(day.credits) ? day.credits.filter(function (c) { return c && c.title; }) : [];
		var box = $('sokCredits');
		box.textContent = '';
		if (!credits.length) { box.hidden = true; return; }
		credits.forEach(function (c) {
			var line = el('p', 'sok-credit');
			line.appendChild(document.createTextNode('This week\u2019s mechanic was brought to you by: '));
			var url = String(c.url || '');
			if (/^https?:\/\//i.test(url)) {
				var a = el('a', null, c.title);
				a.href = url;
				a.target = '_blank';
				a.rel = 'noopener';
				line.appendChild(a);
			} else {
				line.appendChild(el('b', null, c.title));
			}
			box.appendChild(line);
			if (c.note) box.appendChild(el('p', 'sok-credit-note', c.note));
		});
		box.hidden = false;
	}

	function showDay(day, listed, days) {
		// Neighbours come from the released days only, so the page never links
		// forward to an unreleased puzzle (even when viewing one directly).
		var prev = null, next = null;
		listed.forEach(function (d) {
			if (d.date < day.date) prev = d;
			else if (d.date > day.date && !next) next = d;
		});
		var latest = listed[listed.length - 1];
		var isLatest = !!latest && latest.date === day.date;
		document.title = 'sokobandl · ' + day.date;

		var dateEl = $('sokDate');
		dateEl.appendChild(el('b', null, prettyDate(day.date)));
		var tag = day.date === today ? 'today' : (day.date > today ? 'upcoming' : '');
		dateEl.appendChild(document.createTextNode((tag ? ' · ' + tag : '') + ' · ' + summary(day)));
		if (day.tutorials && day.tutorials.length) {
			dateEl.appendChild(el('br'));
			dateEl.appendChild(document.createTextNode(
				'New today: ' + day.tutorials.join(', ') + '. A short untimed tutorial comes first.'));
		}

		// The first released day of this day's week (weeks start on Monday;
		// the manifest's weekId groups them). Offered when it isn't this day.
		var weekStart = null;
		listed.forEach(function (d) {
			if (!weekStart && d.weekId && d.weekId === day.weekId) weekStart = d;
		});

		var nav = $('sokNav');
		if (weekStart && weekStart.date !== day.date) {
			var ws = el('a', null, '⇤ Mon'); ws.href = dayLink(weekStart.date);
			ws.title = 'start of the week: ' + prettyDate(weekStart.date); nav.appendChild(ws);
		}
		if (prev) { var p = el('a', null, '← ' + navDate(prev.date)); p.href = dayLink(prev.date); p.title = prettyDate(prev.date); nav.appendChild(p); }
		var arch = el('a', null, 'archive'); arch.href = '?archive'; nav.appendChild(arch);
		// The public leaderboard (rank, name, time) is open to anyone, solved or
		// not; it opens as a popup (openBoard in runGame). Replays are their own page.
		var board = el('a', null, 'leaderboard'); board.href = '#leaderboard'; board.id = 'sokBoardLink'; nav.appendChild(board);
		if (next) { var n = el('a', null, navDate(next.date) + ' →'); n.href = dayLink(next.date); n.title = prettyDate(next.date); nav.appendChild(n); }
		// Today's puzzle (the latest released one), whenever this isn't it.
		if (!isLatest && latest) {
			var l = el('a', null, 'today ⇥'); l.href = './'; l.title = prettyDate(latest.date); nav.appendChild(l);
		}
		// On phones the row splits in two (assets/sokobandl.css): archive and
		// leaderboard on the first line, the links that change the day on the
		// second. Tag them, and add the invisible line break the CSS uses.
		[].forEach.call(nav.children, function (a) {
			var h = a.getAttribute('href') || '';
			a.classList.add(h.indexOf('?d=') === 0 || h === './' ? 'sok-nav-day' : 'sok-nav-page');
		});
		nav.appendChild(el('span', 'sok-nav-break'));

		$('sokGame').hidden = false;
		showCredits(day);
		runGame(day, days || listed);
	}

	// ---- the game ----------------------------------------------------------

	function runGame(day, days) {
		var frame = $('sokFrame');
		var status = $('sokStatus');
		var rec = loadRecord(day.date);
		var ticking = null;
		var moves = 0;
		var onTutorial = false;

		// ---- the action trace (assets/sokobandl-trace.js): every intent and
		// every accepted move, with timing, kept in this browser only.
		var Trace = window.SokobandlTrace;
		var recorder = Trace ? Trace.open(day) : { add: function () {}, flush: function () {}, trace: null };
		// Directions come from the page itself: its `move` message carries
		// `dir` (0 up, 1 down, 2 left, 3 right, 4 action). Intents are recorded
		// separately (watchInputs below) so rejected inputs are visible too.
		function noteInput(kind, dir, src) {
			return recorder.add('input', dir == null ? { kind: kind, src: src } : { kind: kind, dir: dir, src: src });
		}

		// Host-driven inputs carry their source with them; the page ignores the
		// extra field and the capture listener inside the frame records it.
		function post(msg, src) {
			if (frame.contentWindow) {
				frame.contentWindow.postMessage(Object.assign({ source: HOST, src: src || 'host' }, msg), '*');
			}
		}

		// The page reports documentElement.scrollHeight, which is never smaller
		// than the frame it sits in, so trusting it alone only ever grows the
		// frame. The pages are same-origin, so measure the content directly and
		// fall back to the reported height if that is ever not possible.
		function fitFrame(reported) {
			var h = reported;
			try {
				var doc = frame.contentDocument;
				if (doc && doc.documentElement) h = doc.documentElement.getBoundingClientRect().height;
			} catch (e) { /* cross-origin: use the reported height */ }
			frame.style.height = Math.min(900, Math.ceil(h) + 8) + 'px';
		}

		function setStatus(html, dead) {
			status.innerHTML = html;
			status.classList.toggle('is-dead', !!dead);
		}
		function showTimer(deadHint) {
			var t = rec.startedAt ? fmt(Date.now() - rec.startedAt) : '0:00';
			setStatus('time <b>' + t + '</b> · ' + moves + ' moves' +
				(deadHint ? ' · you fell in — undo or reset' : ''), deadHint);
		}
		// Crossword rules: the clock runs from the moment the day's board is on
		// screen, and survives reloads (startedAt is stored immediately).
		function startTimer() {
			if (rec.finishedAt) return;
			if (!rec.startedAt) { rec.startedAt = Date.now(); saveRecord(day.date, rec); }
			if (!ticking) ticking = setInterval(function () { showTimer(false); }, 250);
			showTimer(false);
		}
		function finish(m, undos, justWon) {
			if (ticking) { clearInterval(ticking); ticking = null; }
			if (!rec.finishedAt) {
				rec.finishedAt = Date.now();
				rec.elapsedMs = rec.finishedAt - (rec.startedAt || rec.finishedAt);
				rec.moves = m;
				rec.undos = undos;
			}
			// Undos and restarts over the whole solve come from the trace; the
			// page's own `undos` only covers the attempt that won (a restart
			// zeroes it). Only trust the trace if its puzzle win is this solve,
			// so a replay recorded after an untraced solve can't stand in for it.
			if (typeof rec.restarts !== 'number' && recorder.trace && Trace) {
				var c = Trace.puzzleCounts(recorder.trace);
				if (c.solved && Math.abs(recorder.trace.t0 + c.winT - rec.finishedAt) < 5000) {
					rec.restarts = c.restarts;
					rec.totalUndos = c.undos;
				}
			}
			// The joke tail is picked once and kept, so the copied text is stable.
			if (typeof rec.tail !== 'string') rec.tail = resultTail(rec.elapsedMs);
			saveRecord(day.date, rec);
			setStatus('solved in <b>' + fmt(rec.elapsedMs) + '</b> · ' + resultDetail(rec), false);
			$('sokResultText').textContent = 'I beat the ' + day.date + ' sokobandl in ' +
				fmt(rec.elapsedMs) + ' (' + resultDetail(rec) + ')' + (rec.tail || '!');
			$('sokResult').hidden = false;
			showLeaderboard();
			if (justWon) offerSend();
		}

		// ---- the leaderboard (assets/sokobandl-api.js). Optional and never in
		// the game's way: if the API can't be reached, sending just says so.
		var API = window.SokobandlAPI;
		var sendDlg = $('sokSendDlg');

		// The trace of this solve, if the recording covers it (solves from
		// before recording existed can't be sent). The user-agent is dropped.
		function solvedTrace() {
			var t = recorder.trace;
			if (!t || !Trace || !rec.finishedAt) return null;
			var c = Trace.puzzleCounts(t);
			if (!c.solved || Math.abs(t.t0 + c.winT - rec.finishedAt) > 5000) return null;
			var copy = {};
			Object.keys(t).forEach(function (k) { if (k !== 'ua') copy[k] = t[k]; });
			return copy;
		}
		function showLeaderboard() {
			if (!API) return;
			$('sokLb').hidden = false;
			var pass = API.pass(day.date);
			var line = $('sokLbLine');
			if (pass) {
				$('sokSend').hidden = true;
				line.textContent = 'sent as ' + pass.name;
				// Where it stands now (others may have sent since).
				API.leaderboard(day.date).then(function (b) {
					if (!b.ok) return;
					var me = b.entries.filter(function (e) { return e.name === pass.name; })[0];
					if (me) line.textContent = 'sent as ' + pass.name + ' \u00b7 #' + me.rank + ' of ' + b.total + ' so far';
				});
			} else if (solvedTrace()) {
				$('sokSend').hidden = false;
				line.textContent = '';
			} else {
				$('sokSend').hidden = true;
				line.textContent = 'This solve was before replays were recorded, so it can\u2019t be sent.';
			}
		}

		// The leaderboard popup: rank, name, time for this day. With this
		// browser's pass for the day, every other row gets "compare", which opens
		// the replay page with both solves loaded.
		var boardDlg = $('sokBoardDlg');
		function openBoard() {
			if (typeof boardDlg.showModal === 'function') boardDlg.showModal(); else boardDlg.setAttribute('open', '');
			$('sokBoardDay').textContent = prettyDate(day.date);
			$('sokBoardReplay').href = 'replay/?d=' + day.date;
			var list = $('sokBoardList'), note = $('sokBoardNote');
			list.textContent = '';
			if (!API) { note.textContent = 'The leaderboard isn\u2019t available here.'; return; }
			note.textContent = 'loading\u2026';
			API.leaderboard(day.date).then(function (b) {
				if (!b.ok) { note.textContent = 'The leaderboard isn\u2019t reachable right now.'; return; }
				var pass = API.pass(day.date);
				list.textContent = '';
				b.entries.forEach(function (e) {
					var mine = !!pass && pass.name === e.name;
					var li = el('li', 'sok-lbrow' + (mine ? ' is-me' : ''));
					li.appendChild(el('span', 'sok-lbrow-rank', '#' + e.rank));
					li.appendChild(el('span', 'sok-lbrow-name', e.name + (mine ? ' (you)' : '')));
					li.appendChild(el('span', 'sok-lbrow-time', fmt(e.timeMs)));
					if (pass && !mine) {
						var a = el('a', 'sok-lbrow-btn', 'compare');
						a.href = 'replay/?d=' + day.date + '&with=' + encodeURIComponent(e.name);
						li.appendChild(a);
					} else if (pass) {
						// keep your own time lined up with everyone else's
						var gap = el('span', 'sok-lbrow-btn', 'compare');
						gap.style.visibility = 'hidden';
						gap.setAttribute('aria-hidden', 'true');
						li.appendChild(gap);
					}
					list.appendChild(li);
				});
				note.textContent =
					!b.entries.length ? 'No one has sent a result for this day yet.' :
					pass ? (b.total === 1 ? 'Just you so far.' : '') :
					rec.finishedAt ? 'Send your result to compare replays.' :
					'Solve this day\u2019s puzzle and send your result to compare replays.';
			});
		}
		$('sokBoardLink').addEventListener('click', function (e) { e.preventDefault(); openBoard(); });
		$('sokBoardFromResult').addEventListener('click', openBoard);
		$('sokBoardClose').addEventListener('click', function () { if (boardDlg.close) boardDlg.close(); else boardDlg.removeAttribute('open'); });
		boardDlg.addEventListener('click', function (e) { if (e.target === boardDlg && boardDlg.close) boardDlg.close(); });
		boardDlg.addEventListener('close', function () { try { frame.contentWindow.focus(); } catch (e) { /* ignore */ } });

		function openSend() {
			$('sokSendName').value = API.lastName();
			$('sokSendMsg').textContent = '';
			$('sokSendResult').textContent = 'solved in ' + fmt(rec.elapsedMs) + ' \u00b7 ' + resultDetail(rec);
			if (typeof sendDlg.showModal === 'function') sendDlg.showModal(); else sendDlg.setAttribute('open', '');
			// On phones, don't throw the keyboard up unasked; a tap on the box does it.
			var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
			if (!coarse) { $('sokSendName').focus(); $('sokSendName').select(); }
			else $('sokSendGo').focus();
		}
		$('sokSend').addEventListener('click', openSend);

		// Right after the day's puzzle is solved, offer the leaderboard as a
		// popup, once per solve: a short pause first so the win banner is seen.
		// Only when the solve can be sent and hasn't been, and nothing else is
		// open. "send to leaderboard" under the result stays as the way back.
		function offerSend() {
			if (!API || API.pass(day.date) || rec.lbOffered || !solvedTrace()) return;
			rec.lbOffered = true;
			saveRecord(day.date, rec);
			setTimeout(function () {
				if (API.pass(day.date) || sendDlg.open || boardDlg.open || tutDialog.open || $('sokAbout').open) return;
				openSend();
			}, 900);
		}
		$('sokSendName').addEventListener('input', function () {
			var v = this.value.replace(/[^a-z]/gi, '').toUpperCase().slice(0, 3);
			if (v !== this.value) this.value = v;
		});
		$('sokSendForm').addEventListener('submit', function (e) {
			e.preventDefault();
			var name = $('sokSendName').value.trim();
			var msg = $('sokSendMsg');
			if (!API.NAME_RE.test(name)) { msg.textContent = 'Three letters, please.'; return; }
			var trace = solvedTrace();
			if (!trace) { msg.textContent = 'This solve can\u2019t be sent.'; return; }
			var go = $('sokSendGo');
			go.disabled = true;
			msg.textContent = 'sending\u2026';
			API.submit(day.date, name.toUpperCase(), trace).then(function (r) {
				go.disabled = false;
				if (r.ok) {
					if (sendDlg.close) sendDlg.close(); else sendDlg.removeAttribute('open');
					showLeaderboard();
					if (r.alreadySubmitted) $('sokLbLine').textContent = 'this solve was already sent as ' + r.result.name;
					return;
				}
				msg.textContent =
					r.reason === 'taken' ? name.toUpperCase() + ' is taken today. Try another.' :
					r.reason === 'unreachable' ? 'Couldn\u2019t reach the leaderboard. Your result is safe here, so try again later.' :
					'The leaderboard didn\u2019t accept this solve (' + r.message + ').';
			});
		});
		$('sokSendClose').addEventListener('click', function () { if (sendDlg.close) sendDlg.close(); else sendDlg.removeAttribute('open'); });
		$('sokSendSkip').addEventListener('click', function () { if (sendDlg.close) sendDlg.close(); else sendDlg.removeAttribute('open'); });
		sendDlg.addEventListener('close', function () { try { frame.contentWindow.focus(); } catch (e) { /* ignore */ } });
		sendDlg.addEventListener('click', function (e) { if (e.target === sendDlg && sendDlg.close) sendDlg.close(); });

		function shareText() { return $('sokResultText').textContent + '\n' + shareLink(day.date); }

		$('sokCopy').addEventListener('click', function () {
			var text = shareText();
			var done = function () { $('sokCopied').textContent = 'copied'; };
			var fail = function () { $('sokCopied').textContent = text; };
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(text).then(done, fail);
			} else { fail(); }
		});
		if (navigator.share) {
			$('sokShare').hidden = false;
			$('sokShare').addEventListener('click', function () {
				navigator.share({ text: shareText() }).catch(function () { /* dismissed */ });
			});
		}

		function record(m) {
			switch (m.type) {
				case 'ready':
					relabelLevelBar(frame.contentDocument, m.levels.filter(function (l) { return l.tutorial; }).length);
					if (recorder.trace) recorder.trace.levels = m.levels;
					recorder.add('ready', { level: m.current });
					// Recording is always on; the export buttons stay hidden unless
					// the URL carries &trace=show (a quiet door while the study
					// side is undecided).
					if (new URLSearchParams(location.search).get('trace') === 'show') $('sokTrace').hidden = false;
					break;
				case 'level': recorder.add('level', { index: m.index, tutorial: !!m.tutorial }); break;
				case 'move':
					recorder.add('move', typeof m.dir === 'number'
						? { index: m.index, moves: m.moves, dir: m.dir }
						: { index: m.index, moves: m.moves });
					break;
				case 'blocked': recorder.add('blocked', { index: m.index, dir: m.dir }); break;
				case 'undo': recorder.add('undo', { index: m.index, moves: m.moves }); break;
				case 'reset': recorder.add('reset', { index: m.index }); break;
				case 'dead': recorder.add('dead', { index: m.index, moves: m.moves }); break;
				case 'win': recorder.add('win', { index: m.index, moves: m.moves, undos: m.undos, tutorial: !!m.tutorial }); recorder.flush(); break;
				case 'error': recorder.add('error', { message: String(m.message) }); break;
			}
		}

		// ---- messages from the sealed page
		window.addEventListener('message', function (e) {
			var m = e.data;
			if (!m || m.source !== PLAYER || e.source !== frame.contentWindow) return;
			if (m.type === 'size') { fitFrame(m.height); return; }
			record(m);
			if (m.type === 'error') { setStatus(m.message, true); return; }
			if (rec.finishedAt) return;                     // already solved: the result line stays put
			switch (m.type) {
				case 'ready':
					onTutorial = !!m.levels[m.current].tutorial;
					moves = 0;
					if (onTutorial) setStatus('tutorial first — the clock starts on the day’s puzzle', false);
					else startTimer();
					break;
				case 'level':
					onTutorial = !!m.tutorial;
					moves = 0;
					if (onTutorial) { if (!rec.startedAt) setStatus('tutorial first — the clock starts on the day’s puzzle', false); else showTimer(false); }
					else startTimer();
					break;
				case 'move':
				case 'undo':
					moves = m.moves;
					if (!onTutorial) showTimer(false);
					break;
				case 'dead':
					moves = m.moves;
					if (!onTutorial) showTimer(true);
					else setStatus('you fell in — undo or reset', true);
					break;
				case 'win':
					if (!m.tutorial) finish(m.moves, m.undos, true);
					else setStatus('tutorial done — on to the puzzle', false);
					break;
			}
		});

		// ---- driving the page: buttons, hold-to-rewind, forwarded keys
		var rewind = null;
		function startRewind() {
			if (rewind) return;
			post({ type: 'undo' }, 'button');
			rewind = { delay: setTimeout(function () {
				rewind.tick = setInterval(function () { post({ type: 'undo' }, 'rewind'); }, 90);
			}, 320) };
			$('sokUndo').classList.add('is-held');
		}
		function stopRewind() {
			if (!rewind) return;
			clearTimeout(rewind.delay);
			clearInterval(rewind.tick);
			rewind = null;
			$('sokUndo').classList.remove('is-held');
		}

		var undoBtn = $('sokUndo');
		undoBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); startRewind(); });
		['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
			undoBtn.addEventListener(ev, function () { stopRewind(); undoBtn.blur(); });
		});
		undoBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
		undoBtn.addEventListener('keydown', function (e) {
			// Space/Enter on the focused button: one undo, and don't let the key
			// fall through to the forwarding handler below as an action press.
			if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); post({ type: 'undo' }, 'button'); }
		});

		$('sokReset').addEventListener('click', function () { post({ type: 'reset' }, 'button'); this.blur(); });

		// Two fingers resting anywhere on the shell (outside the board — the
		// iframe is its own document and keeps its touches) rewinds until lifted.
		var game = $('sokGame');
		game.addEventListener('touchstart', function (e) {
			if (e.touches.length >= 2) { e.preventDefault(); startRewind(); }
		}, { passive: false });
		game.addEventListener('touchmove', function (e) {
			if (rewind) e.preventDefault();
		}, { passive: false });
		['touchend', 'touchcancel'].forEach(function (ev) {
			game.addEventListener(ev, function (e) { if (e.touches.length < 2) stopRewind(); });
		});
		window.addEventListener('blur', stopRewind);

		// The sealed page's own touch handlers are passive, so a swipe on the
		// board would also scroll (or pull-to-refresh, or back-navigate) the
		// page around it. The pages are same-origin, so add a guard from here
		// rather than changing them: nothing inside the embed needs to scroll,
		// so a touch that moves inside it is always the player's swipe.
		function lockTouches(doc) {
			if (!doc || !doc.body || doc.body.dataset.sokLocked) return;
			doc.body.dataset.sokLocked = '1';
			var style = doc.createElement('style');
			style.textContent = 'html, body, canvas { touch-action: none; overscroll-behavior: none; }';
			doc.head.appendChild(style);
			doc.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });
		}

		// Every input reaches the sealed page as one of three events on its
		// window: a keydown, a touchend (swipe), or a host message. Capture-phase
		// listeners there see each one just before the page's own handler runs
		// and record the intent. The key map and the swipe rule (18px dead zone,
		// dominant axis) mirror the page's; keep them in step if that changes.
		var BOARD_KEYS = {
			arrowup: ['move', 0], w: ['move', 0], arrowdown: ['move', 1], s: ['move', 1],
			arrowleft: ['move', 2], a: ['move', 2], arrowright: ['move', 3], d: ['move', 3],
			x: ['move', 4], ' ': ['move', 4], r: ['reset'], z: ['undo'], u: ['undo'],
			n: ['next'], enter: ['next'], p: ['prev']
		};
		function watchInputs(doc) {
			if (!doc || !doc.body || doc.body.dataset.sokWatched) return;
			doc.body.dataset.sokWatched = '1';
			var win = doc.defaultView;
			win.addEventListener('keydown', function (e) {
				if (e.metaKey || e.ctrlKey || e.altKey) return;
				var k = BOARD_KEYS[e.key.toLowerCase()];
				if (k) noteInput(k[0], k[1], 'key');
			}, true);
			var start = null;
			win.addEventListener('touchstart', function (e) {
				start = e.target && e.target.tagName === 'CANVAS' ? [e.touches[0].clientX, e.touches[0].clientY] : null;
			}, { capture: true, passive: true });
			win.addEventListener('touchend', function (e) {
				if (!start) return;
				var dx = e.changedTouches[0].clientX - start[0], dy = e.changedTouches[0].clientY - start[1];
				start = null;
				if (Math.abs(dx) < 18 && Math.abs(dy) < 18) return;
				noteInput('move', Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 2) : (dy > 0 ? 1 : 0), 'swipe');
			}, { capture: true, passive: true });
			win.addEventListener('message', function (e) {
				var d = e.data;
				if (!d || d.source !== HOST) return;
				if (d.type === 'move') noteInput('move', d.dir, d.src);
				else if (d.type === 'undo' || d.type === 'reset' || d.type === 'next' || d.type === 'prev') noteInput(d.type, undefined, d.src);
			}, true);
		}

		// ---- exporting the trace
		function traceNote(text) { $('sokTraceNote').textContent = text; }
		$('sokTraceSave').addEventListener('click', function () {
			if (!recorder.trace) return;
			recorder.flush();
			traceNote('saved ' + Trace.download(recorder.trace));
		});
		$('sokTraceCopy').addEventListener('click', function () {
			if (!recorder.trace) return;
			recorder.flush();
			Trace.encode(recorder.trace).then(function (text) {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					return navigator.clipboard.writeText(text).then(function () {
						traceNote('copied (' + Math.round(text.length / 1024) + ' KB)');
					});
				}
				throw new Error('no clipboard');
			}).catch(function () { traceNote('could not copy — use download instead'); });
		});

		// ---- "tutorials for this week": a popup that plays every tutorial
		// level of this day's week, up to and including this day, in the order
		// they appeared, without leaving the page. Each one runs in its own
		// iframe of the page that introduced it, jumped straight to that
		// tutorial level. That frame's messages never reach the timer or the
		// trace (both only listen to the main frame), and it is kept on its
		// tutorial: the page's "next level" keys are swallowed and, as a
		// fallback, any switch to a non-tutorial level is sent back.
		var tutDialog = $('sokTutorials');
		function setupTutorials() {
			var list = [];
			(days || []).forEach(function (d) {
				if (d.weekId !== day.weekId || d.date > day.date) return;
				var n = Array.isArray(d.tutorials) ? d.tutorials.length : 0;
				for (var i = 0; i < n; i++) list.push({ day: d, index: i, count: n });
			});
			// Only worth offering if some tutorial lives on another day; this
			// day's own tutorial already opens its page.
			if (!list.some(function (t) { return t.day.date !== day.date; })) return;
			$('sokTutBtn').hidden = false;

			var DONE = 'sokobandl:tutorials-done';
			var done = {};
			try { done = JSON.parse(localStorage.getItem(DONE) || '{}') || {}; } catch (e) { done = {}; }
			var tFrame = $('sokTutFrame'), chips = $('sokTutList'), note = $('sokTutNote');
			var current = null, buttons = [];

			function tPost(msg) {
				if (tFrame.contentWindow) tFrame.contentWindow.postMessage(Object.assign({ source: HOST }, msg), '*');
			}
			function keyOf(t) { return t.day.date + '#' + t.index; }
			function label(t) {
				var d = new Date(t.day.date + 'T12:00:00');
				var name = d.toLocaleDateString(undefined, { weekday: 'long' });
				return name + (t.count > 1 ? ' ' + (t.index + 1) : '') + (t.day.date === day.date ? ' (today\u2019s page)' : '');
			}
			function open(i) {
				current = list[i];
				buttons.forEach(function (b, j) { b.classList.toggle('is-current', j === i); });
				note.textContent = '';
				var src = current.day.file + '?embed=1&bar=0';
				if (tFrame.getAttribute('src') === src) { tPost({ type: 'load', index: current.index }); focusFrame(); }
				else { tFrame.setAttribute('src', src); }
			}
			function focusFrame() { try { tFrame.contentWindow.focus(); } catch (e) { /* ignore */ } }

			list.forEach(function (t, i) {
				var b = el('button', 'sok-tut-chip', label(t));
				b.type = 'button';
				if (done[keyOf(t)]) b.classList.add('is-done');
				b.addEventListener('click', function () { open(i); });
				chips.appendChild(b);
				buttons.push(b);
			});

			tFrame.addEventListener('load', function () {
				try {
					var doc = tFrame.contentDocument;
					lockTouches(doc);
					// The win banner's "press Enter / N for the next level" doesn't
					// apply here (those keys are swallowed), so hide that line.
					var st = doc.createElement('style');
					st.textContent = '#banner small { display: none; }';
					doc.head.appendChild(st);
					doc.defaultView.addEventListener('keydown', function (e) {
						var k = e.key.toLowerCase();
						if (k === 'n' || k === 'p' || k === 'enter') { e.stopImmediatePropagation(); e.preventDefault(); }
						// Focus lives in this frame, so the dialog never sees Escape itself.
						if (k === 'escape' && tutDialog.close) { e.preventDefault(); tutDialog.close(); }
					}, true);
				} catch (e) { /* cross-origin guard */ }
			});

			window.addEventListener('message', function (e) {
				var m = e.data;
				if (!m || m.source !== PLAYER || e.source !== tFrame.contentWindow || !current) return;
				if (m.type === 'size') {
					var h = m.height;
					try { h = tFrame.contentDocument.documentElement.getBoundingClientRect().height; } catch (err) { /* keep */ }
					tFrame.style.height = Math.min(640, Math.ceil(h) + 8) + 'px';
				} else if (m.type === 'ready') {
					if (m.current !== current.index) tPost({ type: 'load', index: current.index });
					focusFrame();
				} else if (m.type === 'level' && !m.tutorial) {
					tPost({ type: 'load', index: current.index });
				} else if (m.type === 'dead') {
					note.textContent = 'you fell in \u2014 undo or reset';
				} else if (m.type === 'move' || m.type === 'undo' || m.type === 'level') {
					note.textContent = '';
				} else if (m.type === 'win' && m.tutorial) {
					done[keyOf(current)] = 1;
					try { localStorage.setItem(DONE, JSON.stringify(done)); } catch (err) { /* ignore */ }
					buttons[list.indexOf(current)].classList.add('is-done');
					var nextI = list.indexOf(current) + 1;
					note.textContent = nextI < list.length ? 'done! pick the next one above' : 'done! now go solve today\'s puzzle!';
				}
			});

			$('sokTutBtn').addEventListener('click', function () {
				if (typeof tutDialog.showModal === 'function') tutDialog.showModal(); else tutDialog.setAttribute('open', '');
				// Start on the first one not yet finished.
				var first = list.findIndex(function (t) { return !done[keyOf(t)]; });
				open(first < 0 ? 0 : first);
			});
			$('sokTutUndo').addEventListener('click', function () { tPost({ type: 'undo' }); focusFrame(); });
			$('sokTutReset').addEventListener('click', function () { tPost({ type: 'reset' }); focusFrame(); });
			$('sokTutClose').addEventListener('click', function () { if (tutDialog.close) tutDialog.close(); else tutDialog.removeAttribute('open'); });
			tutDialog.addEventListener('close', function () {
				try { frame.contentWindow.focus(); } catch (e) { /* ignore */ }
			});
			// Clicking the dimmed backdrop closes it too.
			tutDialog.addEventListener('click', function (e) { if (e.target === tutDialog && tutDialog.close) tutDialog.close(); });
		}

		// Keys pressed while the shell (not the iframe) has focus still play.
		var KEYS = {
			arrowup: { type: 'move', dir: 0 }, w: { type: 'move', dir: 0 },
			arrowdown: { type: 'move', dir: 1 }, s: { type: 'move', dir: 1 },
			arrowleft: { type: 'move', dir: 2 }, a: { type: 'move', dir: 2 },
			arrowright: { type: 'move', dir: 3 }, d: { type: 'move', dir: 3 },
			x: { type: 'move', dir: 4 }, ' ': { type: 'move', dir: 4 },
			z: { type: 'undo' }, u: { type: 'undo' }, r: { type: 'reset' }
		};
		window.addEventListener('keydown', function (e) {
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			if (tutDialog.open || $('sokAbout').open || sendDlg.open || boardDlg.open) return;   // a popup has the keys
			var msg = KEYS[e.key.toLowerCase()];
			if (!msg) return;
			e.preventDefault();
			post(msg, 'shell-key');
		});

		frame.addEventListener('load', function () {
			try {
				frame.contentWindow.focus();
				lockTouches(frame.contentDocument);
				watchInputs(frame.contentDocument);
				relabelLevelBar(frame.contentDocument, Array.isArray(day.tutorials) ? day.tutorials.length : Math.max(0, (day.levels || 1) - 1));
			} catch (e) { /* cross-origin guard */ }
		});

		setupTutorials();

		if (rec.finishedAt) finish(rec.moves, rec.undos);   // beaten on this device already: show it, let them replay
		// The level bar is only useful when there is more than one level (a
		// tutorial day): it is how the player sees "1. tutorial, 2. the puzzle".
		frame.src = day.file + '?embed=1' + (day.levels > 1 ? '' : '&bar=0');
	}

	// ---- boot ----------------------------------------------------------------

	// The "about" popup: static text from _includes/sokobandl-about.md, so it
	// works on every view and even if the puzzle list fails to load.
	(function () {
		var dlg = $('sokAbout');
		if (!dlg) return;
		$('sokAboutBtn').addEventListener('click', function () {
			if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
		});
		$('sokAboutClose').addEventListener('click', function () { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); });
		dlg.addEventListener('click', function (e) { if (e.target === dlg && dlg.close) dlg.close(); });
		dlg.addEventListener('close', function () {
			try { $('sokFrame').contentWindow.focus(); } catch (e) { /* no game on this view */ }
		});
	})();

	$('sokSplash').textContent = pick(TEXT.splashes);

	fetch('index.json', { cache: 'no-cache' })
		.then(function (res) { if (!res.ok) throw new Error('index.json ' + res.status); return res.json(); })
		.then(function (manifest) {
			var days = (manifest.days || []).slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
			// The gate: only days whose date has arrived (local time) are listed
			// or linked. The whole week is committed ahead; this is what hides it.
			var listed = days.filter(function (d) { return d.date <= today; });
			var params = new URLSearchParams(location.search);

			if (params.has('archive')) { showArchive(listed); return; }

			// Accept loose spellings (2026-10-3, 2026/10/03, 2026.10.3) and
			// tidy the address bar to the canonical form, so a hand-typed link
			// still finds its day and anything shared from here is canonical.
			var want = params.get('d');
			if (want) {
				var parts = want.trim().match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);
				if (parts) {
					var canon = parts[1] + '-' + pad(Number(parts[2])) + '-' + pad(Number(parts[3]));
					if (canon !== want) {
						want = canon;
						params.set('d', canon);
						try { history.replaceState(null, '', '?' + params.toString()); } catch (e) { /* ignore */ }
					}
				}
			}
			var day;
			if (want) {
				// A direct link loads even before its date (guessable filename,
				// fine for a puzzle); it just is not listed anywhere until then.
				day = days.find(function (d) { return d.date === want; });
				if (!day) { showEmpty('There is no puzzle for ' + want + '.'); return; }
			} else {
				day = listed[listed.length - 1];   // today's, or the latest before it
				if (!day) {
					var first = days[0];
					showEmpty(first
						? 'The first puzzle arrives on ' + prettyDate(first.date) + '.'
						: 'No puzzles published yet.');
					return;
				}
			}
			showDay(day, listed, days);
		})
		.catch(function (err) {
			showEmpty('The puzzle list could not be loaded (' + err.message + ').');
		});
})();
