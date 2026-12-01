import { browserName, systemName } from "@/lib/device-label";
import type { CallErrorCode } from "@/lib/webrtc/errors";

export const MIC_QUESTION_HINT = "Tap Allow when your browser asks to use the microphone.";

export type MicPlace = {
  userAgent: string;
  applePhone: boolean;
  installed: boolean;
};

type Device = "android" | "ios" | "mac" | "windows" | "other";

type PermissionQuery = {
  query(descriptor: { name: string }): Promise<{ state: string }>;
};

const IN_APP_BROWSER =
  /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Snapchat|MicroMessenger|BytedanceWebview|musical_ly|\bLine\/|; wv\)/;

export function insideAppBrowser(userAgent: string): boolean {
  return IN_APP_BROWSER.test(userAgent);
}

export async function micQuestionPending(permissions: PermissionQuery | undefined): Promise<boolean> {
  try {
    return (await permissions?.query({ name: "microphone" }))?.state === "prompt";
  } catch {
    return false;
  }
}

function deviceOf(place: MicPlace): Device {
  if (place.applePhone) return "ios";
  switch (systemName(place.userAgent)) {
    case "Android":
      return "android";
    case "iPhone":
    case "iPad":
      return "ios";
    case "Mac":
      return "mac";
    case "Windows":
      return "windows";
    default:
      return "other";
  }
}

function siteSteps(device: Device, browser: string | null, installed: boolean): string {
  if (device === "android") {
    if (!installed) return "Tap the icon to the left of the web address, turn on Microphone, then call again.";
    if (browser === null || browser === "Chrome") {
      return "Open Chrome, go to Settings → Site settings → Microphone, allow this site, then call again.";
    }
    return `Open ${browser}'s settings, allow the microphone for this site, then call again.`;
  }
  if (device === "ios") {
    if (installed) return "Close the app completely, open it again and tap Allow when it asks for the microphone.";
    if (browser === null || browser === "Safari") {
      return "In Safari, open the page menu beside the web address, choose Website Settings, set Microphone to Allow, then call again.";
    }
    return `Allow the microphone for this site in ${browser}'s settings, then call again.`;
  }
  return "Click the icon to the left of the web address, set Microphone to Allow, then call again.";
}

function systemSteps(device: Device, browser: string | null): string {
  const app = browser ?? "your browser";
  switch (device) {
    case "android":
      return `Open the phone's Settings → Apps → ${app} → Permissions → Microphone, choose Allow, then call again.`;
    case "ios":
      return `Open Settings, find ${app}, turn on Microphone, then call again.`;
    case "mac":
      return `Open System Settings → Privacy & Security → Microphone, turn on ${app}, reopen it, then call again.`;
    case "windows":
      return "Open Settings → Privacy & security → Microphone, turn on Microphone access and Let desktop apps access your microphone, then call again.";
    default:
      return `Let ${app} use the microphone in the device's settings, then call again.`;
  }
}

export function micHelp(code: CallErrorCode, place: MicPlace): string | null {
  const device = deviceOf(place);
  const browser = browserName(place.userAgent);
  switch (code) {
    case "MIC_PERMISSION_DENIED":
      return siteSteps(device, browser, place.installed);
    case "MIC_BLOCKED_BY_SYSTEM":
      return systemSteps(device, browser);
    case "MIC_IN_APP_BROWSER":
      return "Open this page in Chrome or Safari (this app's menu usually has Open in browser), then call again.";
    case "MIC_PROMPT_DISMISSED":
      return "Call again and tap Allow when your browser asks.";
    default:
      return null;
  }
}
