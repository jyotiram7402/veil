import assert from "node:assert/strict";
import { test } from "node:test";
import { callErrorMessage, classifyMediaError } from "../src/lib/webrtc/errors.ts";
import {
  MIC_QUESTION_HINT,
  insideAppBrowser,
  micHelp,
  micQuestionPending,
} from "../src/lib/webrtc/mic-help.ts";

const UA = {
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneHomeScreen:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  iphoneInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,3; iOS 18_1; en_US)",
  iphoneFacebook:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.40.107]",
  ipadSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
};

const at = (userAgent, { applePhone = false, installed = false } = {}) => ({ userAgent, applePhone, installed });
const refusal = (message) => new DOMException(message, "NotAllowedError");

test("a refusal says who refused: the site setting, the device, or a closed question", () => {
  assert.equal(classifyMediaError(refusal("Permission denied")), "MIC_PERMISSION_DENIED");
  assert.equal(classifyMediaError(refusal("Permission denied by system")), "MIC_BLOCKED_BY_SYSTEM");
  assert.equal(classifyMediaError(refusal("Permission dismissed")), "MIC_PROMPT_DISMISSED");
  assert.equal(classifyMediaError(new DOMException("Insecure", "SecurityError")), "MIC_PERMISSION_DENIED");
});

test("inside another app's browser a refusal sends people to a real browser", () => {
  assert.equal(classifyMediaError(refusal("Permission denied"), true), "MIC_IN_APP_BROWSER");
  assert.equal(classifyMediaError(refusal("Permission denied by system"), true), "MIC_IN_APP_BROWSER");
  assert.equal(
    classifyMediaError(new DOMException("Could not start audio source", "NotReadableError"), true),
    "MIC_UNAVAILABLE",
  );
});

test("every new microphone error has its own words", () => {
  for (const code of ["MIC_BLOCKED_BY_SYSTEM", "MIC_IN_APP_BROWSER", "MIC_PROMPT_DISMISSED"]) {
    assert.notEqual(callErrorMessage(code), callErrorMessage("UNKNOWN"), code);
  }
  assert.equal(callErrorMessage("MIC_PERMISSION_DENIED"), "The microphone is blocked for this site.");
});

test("apps' built-in browsers are told apart from real browsers", () => {
  for (const ua of [UA.androidWebView, UA.iphoneInstagram, UA.iphoneFacebook]) assert.equal(insideAppBrowser(ua), true, ua);
  for (const ua of [UA.androidChrome, UA.androidSamsung, UA.iphoneSafari, UA.iphoneHomeScreen, UA.macChrome, UA.windowsEdge]) {
    assert.equal(insideAppBrowser(ua), false, ua);
  }
});

test("a site that is blocked gets the steps for this phone or computer", () => {
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.androidChrome)), /^Tap the icon to the left of the web address, turn on Microphone/);
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.androidChrome, { installed: true })), /^Open Chrome, go to Settings → Site settings → Microphone/);
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.androidSamsung, { installed: true })), /^Open Samsung Internet's settings/);
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.iphoneSafari)), /^In Safari, open the page menu/);
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.iphoneHomeScreen, { installed: true })), /^Close the app completely/);
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.windowsEdge)), /^Click the icon to the left of the web address/);
});

test("an iPad that calls itself a Mac still gets the iPad steps", () => {
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.ipadSafari, { applePhone: true })), /^In Safari/);
  assert.match(micHelp("MIC_PERMISSION_DENIED", at(UA.ipadSafari)), /^Click the icon/);
});

test("a device that blocks the browser gets the device's own settings", () => {
  assert.match(micHelp("MIC_BLOCKED_BY_SYSTEM", at(UA.androidChrome)), /Settings → Apps → Chrome → Permissions → Microphone/);
  assert.match(micHelp("MIC_BLOCKED_BY_SYSTEM", at(UA.androidSamsung)), /Apps → Samsung Internet → Permissions/);
  assert.match(micHelp("MIC_BLOCKED_BY_SYSTEM", at(UA.macChrome)), /Privacy & Security → Microphone, turn on Chrome, reopen it/);
  assert.match(micHelp("MIC_BLOCKED_BY_SYSTEM", at(UA.windowsEdge)), /Privacy & security → Microphone/);
});

test("other errors bring no steps of their own", () => {
  assert.match(micHelp("MIC_IN_APP_BROWSER", at(UA.iphoneInstagram)), /Chrome or Safari/);
  assert.match(micHelp("MIC_PROMPT_DISMISSED", at(UA.androidChrome)), /tap Allow/);
  for (const code of ["MIC_UNAVAILABLE", "MIC_NOT_FOUND", "ICE_FAILED", "SETUP_FAILED", "UNSUPPORTED"]) {
    assert.equal(micHelp(code, at(UA.androidChrome)), null, code);
  }
});

test("the 'tap Allow' hint shows only while the browser is about to ask", async () => {
  const asked = [];
  const permissions = (state) => ({
    async query(descriptor) {
      asked.push(descriptor.name);
      return { state };
    },
  });
  assert.equal(await micQuestionPending(permissions("prompt")), true);
  assert.equal(await micQuestionPending(permissions("granted")), false);
  assert.equal(await micQuestionPending(permissions("denied")), false);
  assert.deepEqual(asked, ["microphone", "microphone", "microphone"]);
  assert.equal(await micQuestionPending({ query: async () => { throw new TypeError("unsupported name"); } }), false);
  assert.equal(await micQuestionPending(undefined), false);
  assert.match(MIC_QUESTION_HINT, /Tap Allow/);
});
