import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureShortcutDefault, isShortcut, pressedShortcut, shortcutLabel, type KeyPress } from './shortcut';

const press = (key: string, code: string, held = ''): KeyPress => ({ key, code, ctrlKey: held.includes('c'), altKey: held.includes('a'), shiftKey: held.includes('s'), metaKey: held.includes('m') });

test('the default is a valid shortcut everywhere', () => {
  for (const platform of ['win32', 'linux', 'darwin']) assert.ok(isShortcut(captureShortcutDefault(platform)));
  assert.equal(shortcutLabel(captureShortcutDefault('win32'), 'win32', 'fr'), 'Ctrl+Maj+Impr. écran');
  assert.equal(shortcutLabel(captureShortcutDefault('win32'), 'win32', 'en'), 'Ctrl+Shift+PrtScn');
  assert.equal(shortcutLabel(captureShortcutDefault('darwin'), 'darwin', 'fr'), '⌃⌥⌘C');
});

test('none is a choice too', () => {
  assert.ok(isShortcut(''));
  assert.equal(shortcutLabel('', 'win32', 'fr'), '');
});

test('the keys one plays and types with are never taken alone, nor with a single modifier', () => {
  for (const bad of ['A', 'Shift+W', 'Control+C', 'Alt+1', 'Space', 'Control+Space', 'F5', 'Alt+F4', 'Left']) assert.equal(isShortcut(bad), false, bad);
  for (const good of ['Control+Shift+A', 'Control+F9', 'PrintScreen', 'F13', 'Alt+Shift+1', 'Control+Alt+F4']) assert.ok(isShortcut(good), good);
});

test('a hand-edited setting is taken only as the app writes it', () => {
  for (const bad of ['Shift+Control+A', 'Control+Control+A', 'Ctrl+Shift+A', 'Control+Shift+', 'Control+Shift+Escape', 'Control+Shift+a', 'Super+Shift+A', 'F25', 3, null, undefined]) assert.equal(isShortcut(bad), false, String(bad));
});

test('the keys pressed give the shortcut, once one that is not a modifier is', () => {
  assert.equal(pressedShortcut(press('Control', 'ControlLeft', 'c'), 'win32'), null);
  assert.equal(pressedShortcut(press('Shift', 'ShiftLeft', 'cs'), 'win32'), null);
  assert.equal(pressedShortcut(press('S', 'KeyS', 'cs'), 'win32'), 'Control+Shift+S');
  assert.equal(pressedShortcut(press('PrintScreen', 'PrintScreen', 'cs'), 'win32'), 'Control+Shift+PrintScreen');
  assert.equal(pressedShortcut(press('ArrowUp', 'ArrowUp', 'ca'), 'win32'), 'Control+Alt+Up');
  assert.equal(pressedShortcut(press('F13', 'F13'), 'win32'), 'F13');
});

test('an AZERTY keyboard gives the letter it shows and its digits', () => {
  assert.equal(pressedShortcut(press('A', 'KeyQ', 'cs'), 'win32'), 'Control+Shift+A');
  assert.equal(pressedShortcut(press('&', 'Digit1', 'ca'), 'win32'), 'Control+Alt+1');
  // AltGr+E types €: taking it would stop it from being typed.
  assert.equal(pressedShortcut(press('€', 'KeyE', 'ca'), 'win32'), '');
});

test('what cannot be a shortcut is refused: one modifier, the Windows key', () => {
  assert.equal(pressedShortcut(press('s', 'KeyS', 'c'), 'win32'), '');
  assert.equal(pressedShortcut(press('S', 'KeyS', 'ms'), 'win32'), '');
  assert.equal(pressedShortcut(press('S', 'KeyS', 'ms'), 'darwin'), 'Shift+Command+S');
  // Option writes another character: the key says which letter it is.
  assert.equal(pressedShortcut(press('ç', 'KeyC', 'cam'), 'darwin'), 'Control+Alt+Command+C');
});
