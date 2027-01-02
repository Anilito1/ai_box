// Isolated UI tests never need credentials. Disable safeStorage before loading app code: newer Electron async
// storage APIs may still initialize the OS keychain despite Chromium's --use-mock-keychain switch.
const { safeStorage } = require('electron');
safeStorage.isAsyncEncryptionAvailable = async () => false;
safeStorage.isEncryptionAvailable = () => false;
const forbidden = () => { throw new Error('Secure storage is disabled in isolated UI tests'); };
safeStorage.encryptString = forbidden;
safeStorage.decryptString = forbidden;
safeStorage.encryptStringAsync = async () => forbidden();
safeStorage.decryptStringAsync = async () => forbidden();
// Nor a real agent: its master would spend the user's account and act on their folders. Only when asked for by name.
if (process.env.AI_BOX_REAL_AGENTS !== '1') process.env.AI_BOX_STAND_IN = require('node:path').join(__dirname, 'stand-in-claude.mjs');
void import('../dist/main.mjs');
