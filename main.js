'use strict';
const { Plugin, Modal, Setting, Notice, PluginSettingTab, normalizePath, requestUrl, parseYaml, stringifyYaml, getFrontMatterInfo } = require('obsidian');

const STANDARD = ['walc angielski', 'tango', 'walc wiedeński', 'foxtrot', 'quickstep'];
const LATIN = ['samba', 'cha-cha', 'rumba', 'paso doble', 'jive'];
const DANCES = [...STANDARD, ...LATIN];
const FINALS = {
  'standard': ['Standard (5 tańców)', STANDARD],
  'latin': ['Latin (5 tańców)', LATIN],
  '10': ['10 tańców', DANCES],
  '8': ['8 tańców', DANCES.filter(d => d !== 'foxtrot' && d !== 'paso doble')],
};
const DEFAULTS = { folder: 'Utwory', czas_s: 90, przerwa_s: 20 };

function parseLink(text) {
  const t = String(text || '').trim();
  let m = t.match(/^spotify:track:([A-Za-z0-9]{22})$/) ||
    t.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})(?:[/?#]|$)/);
  if (m) return { typ: 'spotify', uri: 'spotify:track:' + m[1], url: 'https://open.spotify.com/track/' + m[1] };
  m = t.match(/^https?:\/\/(?:youtu\.be\/|(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/))([A-Za-z0-9_-]{11})(?:[?&#/]|$)/);
  if (m) { const url = 'https://youtu.be/' + m[1]; return { typ: 'youtube', uri: url, url }; }
  return null;
}

function safeName(s) {
  return String(s).replace(/[\\/:*?"<>|#^\[\]]/g, ' ').replace(/\s+/g, ' ').replace(/^\.+/, '').trim().slice(0, 100) || 'utwor';
}

function toInt(v, fallback, min) {
  const n = Number(String(v).trim());
  return String(v).trim() !== '' && Number.isInteger(n) && n >= min ? n : fallback;
}

async function fetchMeta(link) {
  const base = link.typ === 'spotify' ? 'https://open.spotify.com/oembed?url=' : 'https://www.youtube.com/oembed?format=json&url=';
  const res = await requestUrl({ url: base + encodeURIComponent(link.url) });
  return res.json;
}

function drawFinal(tracks, dances, random = Math.random) {
  const missing = [];
  const picked = [];
  for (const d of dances) {
    const pool = tracks.filter(t => t.taniec === d);
    if (!pool.length) missing.push(d);
    else picked.push(pool[Math.floor(random() * pool.length)]);
  }
  return { picked, missing };
}

const BASE = "filters:\n  and:\n    - file.inFolder(\"Utwory\")\n    - file.ext == \"md\"\nviews:\n  - type: table\n    name: Utwory\n    order:\n      - file.name\n      - wykonawca\n      - taniec\n      - bpm\n      - ocena\n      - czas_s\n      - start_s\n  - type: cards\n    name: Okładki\n    image: note.okladka\n    order:\n      - file.name\n      - wykonawca\n      - taniec\n      - bpm\n      - ocena\n";

const REDIRECT = 'obsidian://dancefloorcraft';
const SCOPES = 'playlist-read-private playlist-read-collaborative';

function parsePlaylist(text) {
  const m = String(text || '').trim().match(/^(?:spotify:playlist:|https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/)([A-Za-z0-9]{22})(?:[/?#]|$)/);
  return m ? m[1] : null;
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString() {
  return base64url(crypto.getRandomValues(new Uint8Array(48)));
}

async function challengeFor(verifier) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(hash));
}

function trackMeta(track) {
  return {
    title: track.name,
    wykonawca: (track.artists || []).map(a => a.name).join(', '),
    thumbnail_url: track.album?.images?.[0]?.url,
  };
}

function tapTempo(taps, now) {
  if (taps.length && now - taps[taps.length - 1] > 2500) taps.length = 0;
  taps.push(now);
  if (taps.length > 16) taps.shift();
  if (taps.length < 4) return null;
  return Math.round(60000 * (taps.length - 1) / (now - taps[0]));
}

function tapButton(el, onBpm) {
  const taps = [];
  new Setting(el).setName('Wystukaj tempo').setDesc('Klikaj w każde uderzenie, co najmniej 4 razy.').addButton(b => {
    b.setButtonText('TAP').setCta();
    b.buttonEl.addEventListener('pointerdown', () => {
      const bpm = tapTempo(taps, Date.now());
      b.setButtonText(bpm === null ? 'TAP ' + taps.length : bpm + ' BPM');
      if (bpm !== null) onBpm(bpm);
    });
  });
}

class ImportModal extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
    this.link = '';
    this.taniec = DANCES[0];
  }
  onOpen() {
    const el = this.contentEl;
    el.createEl('h3', { text: 'Importuj playlistę' });
    new Setting(el).setName('Link do Twojej playlisty Spotify').addText(t => t.onChange(v => { this.link = v; }));
    new Setting(el).setName('Taniec dla całej playlisty').addDropdown(d => {
      DANCES.forEach(x => d.addOption(x, x));
      d.setValue(this.taniec).onChange(v => { this.taniec = v; });
    });
    new Setting(el).addButton(b => b.setButtonText('Importuj').setCta().onClick(async () => {
      if (this.busy) return;
      this.busy = true;
      b.setButtonText('Importuję…');
      try { if (await this.plugin.importPlaylist(this.link, this.taniec)) this.close(); }
      catch (e) { new Notice('Błąd importu: ' + e.message, 8000); }
      finally { this.busy = false; b.setButtonText('Importuj'); }
    }));
  }
  onClose() { this.contentEl.empty(); }
}

class BpmModal extends Modal {
  constructor(plugin, queue) {
    super(plugin.app);
    this.plugin = plugin;
    this.queue = queue;
  }
  onOpen() { this.show(); }
  show() {
    const el = this.contentEl;
    el.empty();
    const item = this.queue[0];
    if (!item) { this.close(); new Notice('Wszystkie utwory mają BPM.'); return; }
    let value = '';
    let input;
    el.createEl('h3', { text: item.tytul });
    el.createEl('p', { text: [item.wykonawca, item.taniec, 'zostało: ' + this.queue.length].filter(Boolean).join(' · ') });
    new Setting(el).addButton(b => b.setButtonText('Otwórz w Spotify').onClick(() => window.open(item.uri)));
    tapButton(el, bpm => { value = String(bpm); input.setValue(value); });
    new Setting(el).setName('BPM').addText(t => { input = t; t.onChange(v => { value = v; }); });
    new Setting(el)
      .addButton(b => b.setButtonText('Pomiń').onClick(() => { this.queue.shift(); this.show(); }))
      .addButton(b => b.setButtonText('Zapisz').setCta().onClick(async () => {
        if (this.busy) return;
        const bpm = toInt(value, null, 1);
        if (bpm === null) { new Notice('Wystukaj lub wpisz BPM.'); return; }
        this.busy = true;
        try {
          await this.app.fileManager.processFrontMatter(item.file, fm => { fm.bpm = bpm; });
          this.queue.shift();
          this.show();
        } catch (e) { new Notice('Błąd zapisu: ' + e.message); }
        finally { this.busy = false; }
      }));
  }
  onClose() { this.contentEl.empty(); }
}

class AddTrackModal extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
    this.data = { link: '', taniec: DANCES[0], tytul: '', wykonawca: '', start_s: '0', czas_s: String(plugin.settings.czas_s), bpm: '', ocena: '' };
  }
  onOpen() {
    const el = this.contentEl;
    el.createEl('h3', { text: 'Dodaj utwór' });
    const field = (name, key, placeholder) => new Setting(el).setName(name).addText(t => {
      t.setValue(this.data[key]).onChange(v => { this.data[key] = v; });
      if (placeholder) t.setPlaceholder(placeholder);
    });
    field('Link Spotify lub YouTube', 'link', 'https://…');
    new Setting(el).setName('Taniec').addDropdown(d => {
      DANCES.forEach(x => d.addOption(x, x));
      d.setValue(this.data.taniec).onChange(v => { this.data.taniec = v; });
    });
    field('Tytuł', 'tytul', 'puste = pobierz z linku');
    field('Wykonawca', 'wykonawca', 'po zalogowaniu do Spotify: puste = automatycznie');
    let bpmInput;
    new Setting(el).setName('BPM (wymagane)').addText(t => { bpmInput = t; t.onChange(v => { this.data.bpm = v; }); });
    tapButton(el, bpm => { this.data.bpm = String(bpm); bpmInput.setValue(this.data.bpm); });
    field('Start (s)', 'start_s');
    field('Czas (s)', 'czas_s');
    field('Ocena 1–5', 'ocena');
    new Setting(el).addButton(b => b.setButtonText('Zapisz').setCta().onClick(async () => {
      if (this.saving) return;
      this.saving = true;
      try { if (await this.plugin.addTrack(this.data)) this.close(); }
      catch (e) { new Notice('Błąd zapisu: ' + e.message); }
      finally { this.saving = false; }
    }));
  }
  onClose() { this.contentEl.empty(); }
}

class DfcSettings extends PluginSettingTab {
  constructor(plugin) { super(plugin.app, plugin); this.plugin = plugin; }
  display() {
    const el = this.containerEl;
    el.empty();
    const s = this.plugin.settings;
    const field = (name, key, parse) => new Setting(el).setName(name).addText(t =>
      t.setValue(String(s[key])).onChange(async v => { s[key] = parse(v); await this.plugin.saveData(s); }));
    field('Folder z utworami', 'folder', v => normalizePath(v.trim() || DEFAULTS.folder));
    new Setting(el).setName('Spotify Client ID')
      .setDesc('Z developer.spotify.com/dashboard. Redirect URI: ' + REDIRECT)
      .addText(t => t.setValue(s.clientId || '').onChange(async v => { s.clientId = v.trim(); await this.plugin.saveData(s); }));
    new Setting(el).setName(s.tokens ? 'Spotify: zalogowano' : 'Spotify: niezalogowano').addButton(b =>
      b.setButtonText(s.tokens ? 'Zaloguj ponownie' : 'Zaloguj').setCta().onClick(() => this.plugin.run(() => this.plugin.login())));
    field('Domyślny czas utworu (s)', 'czas_s', v => toInt(v, DEFAULTS.czas_s, 1));
    field('Przerwa z dżinglem (s)', 'przerwa_s', v => toInt(v, DEFAULTS.przerwa_s, 0));
  }
}

class DanceFloorCraft extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.addSettingTab(new DfcSettings(this));
    this.app.workspace.onLayoutReady(() => this.run(() => this.ensureBase()));
    this.addRibbonIcon('music', 'Dodaj utwór', () => new AddTrackModal(this).open());
    this.addCommand({ id: 'dodaj', name: 'Dodaj utwór', callback: () => new AddTrackModal(this).open() });
    this.addRibbonIcon('list-plus', 'Importuj playlistę', () => new ImportModal(this).open());
    this.addCommand({ id: 'import', name: 'Importuj playlistę Spotify', callback: () => new ImportModal(this).open() });
    this.addCommand({ id: 'bpm', name: 'Uzupełnij brakujące BPM', callback: () => this.run(async () => {
      const { tracks } = await this.readTracks();
      new BpmModal(this, tracks.filter(t => t.bpm === null)).open();
    }) });
    this.addCommand({ id: 'login', name: 'Zaloguj do Spotify', callback: () => this.run(() => this.login()) });
    this.registerObsidianProtocolHandler('dancefloorcraft', params => this.run(() => this.finishLogin(params)));
    this.addCommand({ id: 'eksport', name: 'Eksportuj utwory.json', callback: () => this.run(() => this.exportTracks()) });
    for (const [key, [label]] of Object.entries(FINALS)) {
      this.addCommand({ id: 'final-' + key, name: 'Losuj finał: ' + label, callback: () => this.run(() => this.exportFinal(key)) });
    }
  }
  async run(fn) {
    try { await fn(); } catch (e) { new Notice('Błąd: ' + e.message); }
  }
  async ensureFolder(path) {
    let current = '';
    for (const part of path.split('/')) {
      current = current ? current + '/' + part : part;
      if (!(await this.app.vault.adapter.exists(current))) await this.app.vault.createFolder(current);
    }
  }
  async ensureBase() {
    if (await this.app.vault.adapter.exists('Utwory.base')) return;
    await this.app.vault.create('Utwory.base', BASE.replace('file.inFolder("Utwory")', () => 'file.inFolder(' + JSON.stringify(this.settings.folder) + ')'));
  }
  async login() {
    const clientId = this.settings.clientId;
    if (!/^[0-9a-f]{32}$/i.test(clientId || '')) { new Notice('Najpierw wpisz Spotify Client ID w ustawieniach wtyczki.', 8000); return; }
    const pending = { verifier: randomString(), state: randomString() };
    this.settings.pending = pending;
    await this.saveData(this.settings);
    window.open('https://accounts.spotify.com/authorize?' + new URLSearchParams({
      client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPES,
      state: pending.state, code_challenge_method: 'S256', code_challenge: await challengeFor(pending.verifier),
    }));
  }
  async finishLogin(params) {
    const pending = this.settings.pending;
    if (!pending || params.state !== pending.state) { new Notice('Logowanie odrzucone. Spróbuj jeszcze raz.'); return; }
    if (!params.code) { new Notice('Spotify nie przyznał dostępu.'); return; }
    await this.requestToken({ grant_type: 'authorization_code', code: params.code, redirect_uri: REDIRECT, code_verifier: pending.verifier });
    delete this.settings.pending;
    await this.saveData(this.settings);
    new Notice('Zalogowano do Spotify.');
  }
  async requestToken(body) {
    const res = await requestUrl({
      url: 'https://accounts.spotify.com/api/token', method: 'POST', throw: false,
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams({ client_id: this.settings.clientId, ...body }).toString(),
    });
    if (res.status !== 200) {
      if (body.grant_type === 'refresh_token' && res.status === 400) {
        delete this.settings.tokens;
        await this.saveData(this.settings);
      }
      throw new Error('Spotify odmówił logowania (' + res.status + '). Zaloguj się ponownie.');
    }
    const t = res.json;
    this.settings.tokens = {
      access: t.access_token,
      refresh: t.refresh_token || this.settings.tokens?.refresh,
      expires: Date.now() + (t.expires_in - 60) * 1000,
    };
    await this.saveData(this.settings);
  }
  async api(path) {
    if (!this.settings.tokens) throw new Error('Zaloguj się do Spotify w ustawieniach wtyczki.');
    if (Date.now() >= this.settings.tokens.expires) {
      await this.requestToken({ grant_type: 'refresh_token', refresh_token: this.settings.tokens.refresh });
    }
    const res = await requestUrl({ url: 'https://api.spotify.com/v1' + path, throw: false, headers: { Authorization: 'Bearer ' + this.settings.tokens.access } });
    if (res.status !== 200) {
      const error = new Error('Spotify: błąd ' + res.status);
      error.status = res.status;
      throw error;
    }
    return res.json;
  }
  async importPlaylist(text, taniec) {
    const id = parsePlaylist(text);
    if (!id) { new Notice('Wklej link do playlisty Spotify.'); return false; }
    const items = [];
    for (let offset = 0; ; offset += 50) {
      let page;
      try { page = await this.api('/playlists/' + id + '/items?limit=50&offset=' + offset); }
      catch (e) {
        if (e.status === 403 || e.status === 404) throw new Error('Spotify udostępnia tylko Twoje własne i współdzielone z Tobą playlisty. Skopiuj utwory na własną.');
        throw e;
      }
      if (!page.items) throw new Error('Spotify nie zwrócił zawartości. Skopiuj utwory na własną playlistę.');
      items.push(...page.items);
      if (!page.next) break;
    }
    const { tracks } = await this.readTracks();
    const known = new Set(tracks.filter(t => t.taniec === taniec).map(t => t.uri));
    let added = 0, duplicate = 0, other = 0;
    for (const entry of items) {
      const track = entry.item || entry.track;
      const link = track && track.type === 'track' && !track.is_local && parseLink('spotify:track:' + track.id);
      if (!link) { other++; continue; }
      if (known.has(link.uri)) { duplicate++; continue; }
      await this.createNote(link, taniec, trackMeta(track), { czas_s: this.settings.czas_s });
      known.add(link.uri);
      added++;
    }
    new Notice('Dodano: ' + added + ', już w bazie: ' + duplicate + ', pominięto: ' + other, 8000);
    return true;
  }
  async createNote(link, taniec, meta, extra) {
    const folder = normalizePath(this.settings.folder + '/' + taniec);
    await this.ensureFolder(folder);
    const name = safeName(meta.title);
    let path = folder + '/' + name + '.md';
    for (let i = 2; await this.app.vault.adapter.exists(path); i++) path = folder + '/' + name + ' ' + i + '.md';
    const cover = /^https:\/\/[^\s()]+$/.test(meta.thumbnail_url || '') ? meta.thumbnail_url : null;
    const fm = { taniec, wykonawca: meta.wykonawca || '' };
    fm[link.typ] = link.typ === 'spotify' ? link.uri : link.url;
    fm.start_s = extra.start_s ?? 0;
    fm.czas_s = extra.czas_s;
    if (extra.bpm != null) fm.bpm = extra.bpm;
    if (extra.ocena != null) fm.ocena = extra.ocena;
    if (cover) fm.okladka = cover;
    await this.app.vault.create(path, '---\n' + stringifyYaml(fm) + '---\n\n' + (cover ? '![okładka](' + cover + ')\n\n' : '') + '[Otwórz utwór](' + link.url + ')\n');
    return name;
  }
  async readTracks() {
    const prefix = this.settings.folder + '/';
    const tracks = [];
    const skipped = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(prefix)) continue;
      let fm = null;
      try {
        const info = getFrontMatterInfo(await this.app.vault.read(file));
        if (info.exists) fm = parseYaml(info.frontmatter);
      } catch (e) { fm = null; }
      const link = fm && (parseLink(fm.spotify) || parseLink(fm.youtube));
      if (!link || !DANCES.includes(fm.taniec)) { skipped.push(file.path); continue; }
      tracks.push({
        file, tytul: file.basename, wykonawca: fm.wykonawca ?? '', bpm: fm.bpm ?? null, taniec: fm.taniec, typ: link.typ, uri: link.uri,
        start_s: toInt(fm.start_s ?? 0, 0, 0),
        czas_s: toInt(fm.czas_s ?? this.settings.czas_s, this.settings.czas_s, 1),
      });
    }
    return { tracks, skipped };
  }
  async addTrack(data) {
    const link = parseLink(data.link);
    if (!link) {
      new Notice(parsePlaylist(data.link) ? 'To playlista. Użyj „Importuj playlistę”.' : 'Wklej link do utworu Spotify lub filmu YouTube.', 8000);
      return false;
    }
    const bpm = toInt(data.bpm, null, 1);
    if (bpm === null) { new Notice('Podaj lub wystukaj BPM.'); return false; }
    const { tracks } = await this.readTracks();
    if (tracks.some(t => t.uri === link.uri && t.taniec === data.taniec)) {
      new Notice('Ten utwór jest już w bazie dla tego tańca.'); return false;
    }
    let meta = {};
    try {
      meta = link.typ === 'spotify' && this.settings.tokens
        ? trackMeta(await this.api('/tracks/' + link.uri.split(':')[2]))
        : await fetchMeta(link);
    } catch (e) { new Notice('Nie udało się pobrać danych: ' + e.message); }
    const title = data.tytul.trim() || meta.title;
    const wykonawca = String(data.wykonawca || '').trim() || meta.wykonawca;
    if (!title) { new Notice('Wpisz tytuł ręcznie.'); return false; }
    if (!wykonawca) { new Notice('Wpisz wykonawcę albo zaloguj się do Spotify.'); return false; }
    const ocena = toInt(data.ocena, null, 1);
    const name = await this.createNote(link, data.taniec, { title, wykonawca, thumbnail_url: meta.thumbnail_url }, {
      start_s: toInt(data.start_s, 0, 0), czas_s: toInt(data.czas_s, this.settings.czas_s, 1),
      bpm, ocena: ocena === null ? null : Math.min(ocena, 5),
    });
    new Notice('Dodano: ' + name);
    return true;
  }
  async writeJson(name, value) {
    await this.app.vault.adapter.write(name, JSON.stringify(value, null, 2));
  }
  async exportTracks() {
    const { tracks, skipped } = await this.readTracks();
    await this.writeJson('utwory.json', tracks.map(({ file, ...t }) => t));
    new Notice('utwory.json: ' + tracks.length + ' utworów' + (skipped.length ? ', pominięto ' + skipped.length + ' niepełnych notatek' : ''));
  }
  async exportFinal(key) {
    const [label, dances] = FINALS[key];
    const { tracks } = await this.readTracks();
    // Finał dla Taskera: tylko Spotify.
    const { picked, missing } = drawFinal(tracks.filter(t => t.typ === 'spotify'), dances);
    if (missing.length) { new Notice('Brak utworów Spotify dla: ' + missing.join(', '), 8000); return; }
    await this.writeJson('final.json', { final: label, przerwa_s: this.settings.przerwa_s, utwory: picked.map(({ file, ...t }) => t) });
    new Notice('final.json gotowy: ' + label);
  }
}

module.exports = DanceFloorCraft;
module.exports.helpers = { parseLink, safeName, toInt, drawFinal, FINALS, parsePlaylist, tapTempo, challengeFor };
