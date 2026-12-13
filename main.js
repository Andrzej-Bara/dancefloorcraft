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
    field('Wykonawca (wymagany)', 'wykonawca');
    field('BPM (wymagane)', 'bpm');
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
        tytul: file.basename, wykonawca: fm.wykonawca ?? '', bpm: fm.bpm ?? null, taniec: fm.taniec, typ: link.typ, uri: link.uri,
        start_s: toInt(fm.start_s ?? 0, 0, 0),
        czas_s: toInt(fm.czas_s ?? this.settings.czas_s, this.settings.czas_s, 1),
      });
    }
    return { tracks, skipped };
  }
  async addTrack(data) {
    const link = parseLink(data.link);
    if (!link) { new Notice('Wklej link do utworu Spotify lub filmu YouTube.'); return false; }
    const wykonawca = String(data.wykonawca || '').trim();
    const bpm = toInt(data.bpm, null, 1);
    if (!wykonawca || bpm === null) { new Notice('Podaj wykonawcę i BPM (liczba całkowita).'); return false; }
    const { tracks } = await this.readTracks();
    if (tracks.some(t => t.uri === link.uri && t.taniec === data.taniec)) {
      new Notice('Ten utwór jest już w bazie dla tego tańca.'); return false;
    }
    let title = data.tytul.trim();
    let meta = {};
    try { meta = await fetchMeta(link); } catch (e) { new Notice('Nie udało się pobrać danych z linku.'); }
    title = title || meta.title;
    if (!title) { new Notice('Wpisz tytuł ręcznie.'); return false; }
    const cover = /^https:\/\/[^\s()]+$/.test(meta.thumbnail_url || '') ? meta.thumbnail_url : null;
    const folder = normalizePath(this.settings.folder + '/' + data.taniec);
    await this.ensureFolder(folder);
    const name = safeName(title);
    let path = folder + '/' + name + '.md';
    for (let i = 2; await this.app.vault.adapter.exists(path); i++) path = folder + '/' + name + ' ' + i + '.md';
    const fm = { taniec: data.taniec, wykonawca };
    fm[link.typ] = link.typ === 'spotify' ? link.uri : link.url;
    fm.start_s = toInt(data.start_s, 0, 0);
    fm.czas_s = toInt(data.czas_s, this.settings.czas_s, 1);
    const ocena = toInt(data.ocena, null, 1);
    fm.bpm = bpm;
    if (ocena !== null) fm.ocena = Math.min(ocena, 5);
    if (cover) fm.okladka = cover;
    await this.app.vault.create(path, '---\n' + stringifyYaml(fm) + '---\n\n' + (cover ? '![okładka](' + cover + ')\n\n' : '') + '[Otwórz utwór](' + link.url + ')\n');
    new Notice('Dodano: ' + name);
    return true;
  }
  async writeJson(name, value) {
    await this.app.vault.adapter.write(name, JSON.stringify(value, null, 2));
  }
  async exportTracks() {
    const { tracks, skipped } = await this.readTracks();
    await this.writeJson('utwory.json', tracks);
    new Notice('utwory.json: ' + tracks.length + ' utworów' + (skipped.length ? ', pominięto ' + skipped.length + ' niepełnych notatek' : ''));
  }
  async exportFinal(key) {
    const [label, dances] = FINALS[key];
    const { tracks } = await this.readTracks();
    // Finał dla Taskera: tylko Spotify.
    const { picked, missing } = drawFinal(tracks.filter(t => t.typ === 'spotify'), dances);
    if (missing.length) { new Notice('Brak utworów Spotify dla: ' + missing.join(', '), 8000); return; }
    await this.writeJson('final.json', { final: label, przerwa_s: this.settings.przerwa_s, utwory: picked });
    new Notice('final.json gotowy: ' + label);
  }
}

module.exports = DanceFloorCraft;
module.exports.helpers = { parseLink, safeName, toInt, drawFinal, FINALS };
