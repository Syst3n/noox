'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.resolve(__dirname, '../../../noox-docker/public/index.html'), 'utf8');
const start = html.indexOf('let overlayDirty='), end = html.indexOf('const overlaySettings=', start);
assert(start >= 0 && end > start, 'overlay preview controller is present');
const until = async condition => { for (let n = 0; n < 50; n++) { if (condition()) return; await new Promise(r => setImmediate(r)); } throw Error('preview callback not reached'); };
function file({ valid = true, name = 'logo.png', size = 33, width = 32, height = 32 } = {}) {
  const header = Buffer.alloc(33); if (valid) { Buffer.from('89504e470d0a1a0a', 'hex').copy(header); header.write('IHDR', 12); header.writeUInt32BE(width, 16); header.writeUInt32BE(height, 20); }
  return { name, size, slice: () => ({ arrayBuffer: async () => header.buffer.slice(header.byteOffset, header.byteOffset + header.byteLength) }) };
}
function fixture() {
  const elements = new Map(), readers = [], images = [], canvases = []; let network = 0;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { files: [], value: '', checked: false, hidden: false, disabled: false, className: '', textContent: '', attrs: {}, validity: '',
      querySelectorAll: () => [], getAttribute(name) { return this.attrs[name] ?? null; }, removeAttribute(name) { delete this.attrs[name]; },
      setCustomValidity(value) { this.validity = value; }, get src() { return this.attrs.src; }, set src(value) { this.attrs.src = value; } });
    return elements.get(id);
  };
  class Reader {
    constructor() { this.readyState = 0; readers.push(this); }
    readAsDataURL() { this.readyState = 1; }
    abort() { this.readyState = 2; this.onabort?.(); }
    finish(url) { this.readyState = 2; this.result = url; this.onload?.(); }
  }
  class Image {
    constructor() { this.naturalWidth = 32; this.naturalHeight = 32; images.push(this); }
    finish() { this.onload?.(); }
  }
  const currentStatus = { hasVideo: true, overlay: { enabled: false, hasImage: false, position: 'top-right', size: 15, ready: true } };
  const context = vm.createContext({ $: element, document: { activeElement: null, createElement(type) { assert.equal(type,'canvas'); const canvas={width:0,height:0,getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/png;base64,thumbnail'};canvases.push(canvas);return canvas; } }, currentStatus, busy: false, uploadRequest: false,
    Blob, Uint8Array, DataView, FileReader: Reader, Image, encodeURIComponent, fetch: () => { network++; throw Error('selection must not upload'); } });
  vm.runInContext(html.slice(start, end), context);
  const refresh = () => vm.runInContext('renderOverlay(currentStatus)', context); refresh();
  return { element, readers, images, canvases, currentStatus, refresh, network: () => network,
    select(value) { element('overlayFile').files = value ? [value] : []; return element('overlayFile').onchange(); } };
}
test('selecting a PNG previews it locally before upload and preserves corner/preview across polling', async () => {
  const c = fixture(), selected = c.select(file());
  await until(() => c.readers.length === 1); c.readers[0].finish('data:image/png;base64,first');
  await until(() => c.images.length === 1); c.images[0].finish(); await selected;
  assert.equal(c.element('overlayImage').hidden, false); assert.equal(c.element('overlayImage').src, 'data:image/png;base64,first');
  assert.match(c.element('overlayStatus').textContent, /Prévia local/); assert.equal(c.network(), 0);
  assert.equal(c.element('overlayUpload').disabled, false); assert.equal(c.element('overlayPrepare').disabled, true); assert.equal(c.element('overlaySave').disabled, true);
  c.element('overlayPosition').value = 'bottom-left'; c.element('overlayPosition').onchange(); c.refresh();
  assert.match(c.element('overlayImage').className, /overlay-bottom-left/); assert.equal(c.element('overlayImage').src, 'data:image/png;base64,first');
});
test('invalid selection cannot replace a saved image; a valid replacement clears the error and clearing restores saved preview', async () => {
  const c = fixture(); Object.assign(c.currentStatus.overlay, { hasImage: true, imageVersion: 'stored', enabled: true }); c.refresh();
  await c.select(file({ valid: false })); assert.match(c.element('overlayStatus').textContent, /não é um PNG válido/);
  assert.equal(c.element('overlayUpload').disabled, true); assert.equal(c.element('overlayImage').src, '/api/overlay/image?v=stored');
  const selected = c.select(file()); await until(() => c.readers.length === 1); c.readers[0].finish('data:image/png;base64,replacement');
  await until(() => c.images.length === 1); c.images[0].finish(); await selected;
  assert.equal(c.element('overlayFile').validity, ''); assert.equal(c.element('overlayUpload').disabled, false);
  await c.select(null); assert.equal(c.element('overlayImage').src, '/api/overlay/image?v=stored'); assert.equal(c.element('overlayUpload').disabled, true); assert.equal(c.network(), 0);
});
test('late image decoding from an earlier selection cannot overwrite the newest PNG preview', async () => {
  const c = fixture(), first = c.select(file({ name: 'first.png' }));
  await until(() => c.readers.length === 1); c.readers[0].finish('data:image/png;base64,old'); await until(() => c.images.length === 1);
  const second = c.select(file({ name: 'second.png' })); await until(() => c.readers.length === 2); c.readers[1].finish('data:image/png;base64,new');
  await until(() => c.images.length === 2); c.images[1].finish(); await second;
  c.images[0].finish(); await first; c.refresh();
  assert.equal(c.element('overlayImage').src, 'data:image/png;base64,new'); assert.equal(c.element('overlayFile').validity, ''); assert.equal(c.network(), 0);
});

test('preview accepts 10/30 MiB files and 4096-pixel images, using a thumbnail without uploading', async () => {
  for(const [size,width,height] of [[10*1024**2,32,32],[30*1024**2,4096,2048]]) {
    const c=fixture(), pending=c.select(file({size,width,height}));await until(()=>c.readers.length===1);c.readers[0].finish('data:image/png;base64,large-original');
    await until(()=>c.images.length===1);c.images[0].naturalWidth=width;c.images[0].naturalHeight=height;c.images[0].finish();await pending;
    assert.equal(c.element('overlayUpload').disabled,false);assert.equal(c.element('overlayImage').src,'data:image/png;base64,thumbnail');
    assert(c.canvases[0].width<=1024&&c.canvases[0].height<=1024);assert.equal(c.network(),0);
  }
});
test('preview rejects PNGs over 30 MiB or 4096 pixels before allocating an image preview', async () => {
  for(const options of [{size:30*1024**2+1},{width:4097}]) {
    const c=fixture();await c.select(file(options));assert.equal(c.element('overlayUpload').disabled,true);assert.equal(c.readers.length,0);assert.equal(c.network(),0);
    assert.match(c.element('overlayStatus').textContent,/30 MB|4096/);
  }
});
test('only the PNG visibility control unlocks during prepared live outputs; unprepared, starting, viewer and drain stay locked', () => {
  const c=fixture();Object.assign(c.currentStatus,{running:true,desired:true,destinations:{twitch:{running:true,desired:true,liveOverlay:true},youtube:{running:false,desired:false}}});
  Object.assign(c.currentStatus.overlay,{hasImage:true,prepared:true,liveSwitchPrepared:true,enabled:true});c.refresh();
  assert.equal(c.element('overlayEnabled').disabled,false);assert.equal(c.element('overlaySavedImage').disabled,true);assert.equal(c.element('overlaySave').disabled,true);assert.equal(c.element('overlayPrepare').disabled,true);
  for(const change of [{readOnly:true},{draining:true},{uploading:true}]){Object.assign(c.currentStatus,change);c.refresh();assert.equal(c.element('overlayEnabled').disabled,true);Object.assign(c.currentStatus,Object.fromEntries(Object.keys(change).map(k=>[k,false])));}
  c.currentStatus.destinations.twitch.liveOverlay=false;c.refresh();assert.equal(c.element('overlayEnabled').disabled,true);
  c.currentStatus.destinations.twitch.liveOverlay=true;c.currentStatus.destinations.youtube={desired:true,starting:true};c.refresh();assert.equal(c.element('overlayEnabled').disabled,true);
});
