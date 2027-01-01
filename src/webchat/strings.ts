/** Texts of the chat itself, in English. Everything else on screen comes from the business. */
export const LOADER_TEXT = {
  region: "Web chat",
  button: "Ask us",
  launcher: (name: string) => `Ask us, chat with ${name}`,
  unread: (count: number) => (count === 1 ? "1 unread message" : `${count} unread messages`),
  loading: "Opening the chat",
  loadFailed: "The chat could not be opened. Please try again.",
};

const seconds = (count: number) => (count === 1 ? "1 second" : `${count} seconds`);

export const APP_TEXT = {
  menu: "Chat menu",
  close: "Close chat",
  whatsapp: "Continue on WhatsApp",
  privacy: "Privacy Policy",
  conversation: "Conversation",
  messages: "Messages",
  starters: "Suggested messages",
  composer: "Message",
  placeholder: "Type a message",
  send: "Send message",
  poweredBy: "Powered by",
  newTab: "opens in a new tab",

  // Messages
  you: "You",
  status: { sending: "Sending…", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not sent" },
  sendingLater: "Waiting. It goes out by itself.",
  retry: "Try again",
  edit: "Edit",
  sentNow: "Message sent",
  /** By the code of the contract. Everything else is just "Not sent". */
  failures: {
    NETWORK: "Not sent. Please check your connection.",
    // Decided text (#2811, item 10)
    VERIFICATION_FAILED: "We couldn't verify your request. Please try again.",
    VALIDATION_FAILED: "This message was not accepted. Please change it.",
    INVALID_REQUEST: "This message was not accepted. Please change it.",
    // Files that were ready, and could not go with their message any more
    UPLOADS_DISABLED: "Not sent. File sharing is off. You can still send text messages.",
    UPLOAD_UNAVAILABLE: "Not sent. File sharing is temporarily unavailable. You can still send text messages.",
    FILE_NOT_FOUND: "Not sent. Please attach the file again.",
  } as Record<string, string>,
  reaction: (who: string, emoji: string) => `Reaction from ${who}: ${emoji}`,
  /** After the name of the business. */
  typing: " is typing…",
  waiting: "You can go on browsing. A number at the chat button tells you when there's an answer.",
  newMessages: (count: number) => (count === 1 ? "1 new message" : `${count} new messages`),
  older: "Show earlier messages",
  loadingOlder: "Loading earlier messages…",
  olderLoaded: "Earlier messages loaded",
  olderFailed: "Earlier messages could not be loaded. Try again",
  loadingChat: "Loading your chat…",
  // Decided text (#2814, item 19)
  unknown: "This message cannot be displayed. Please refresh the chat.",
  image: "Photo",
  video: "Video",
  audio: "Audio",
  voice: "Voice message",
  document: "Document",
  location: "Location",

  // Files
  attachFile: "Photo, video or file",
  files: "Files to send",
  caption: "Add a caption",
  captionFor: (name: string) => `Caption for ${name}`,
  addFiles: "Add more files",
  sendFiles: (count: number) => (count === 1 ? "Send 1 file" : `Send ${count} files`),
  filesPicked: (count: number) => (count === 1 ? "1 file is ready to send" : `${count} files are ready to send`),
  sendingFiles: (count: number) => (count === 1 ? "Sending 1 file" : `Sending ${count} files`),
  filesNotSent: "Your files were not sent.",
  removeFile: (name: string) => `Remove ${name}`,
  fileRemoved: (name: string) => `${name} removed`,
  remove: "Remove",
  waitingUntil: (moment: string) => `Waiting until ${moment}`,
  retryAfter: (moment: string) => `You can try again after ${moment}.`,
  loadingFile: "Loading…",
  viewPhoto: "View photo",
  downloadPhoto: "Download photo",
  download: (name: string) => `Download ${name}`,
  play: "Play",
  pause: "Pause",
  position: "Position",
  positionOf: (now: string, length: string) => `${now} of ${length}`,
  tooLongBy: (extra: number) => `${extra === 1 ? "1 character" : `${extra.toLocaleString("en")} characters`} too long`,

  // Voice notes
  recordVoice: "Record a voice message",
  askingMicrophone: "Please allow the microphone in your browser.",
  recording: "Recording",
  stop: "Stop",
  discard: "Discard",
  discarded: "Recording discarded",
  recordingNotSent: "Your recording was not sent.",
  recorded: (length: string) => `Recording stopped after ${length}. You can listen to it before you send it.`,
  stoppedBy: {
    limit: "The recording has reached its longest length.",
    microphone: "The recording ended because the microphone stopped.",
  },
  sendVoice: "Send",

  // Location
  findingLocation: "Finding your location…",
  confirmLocation: "Send this location?",
  placeName: "Name of the place (optional)",
  placeAddress: "Address (optional)",
  sendLocation: "Send location",
  openInMaps: "Open in Maps",

  // Choices and reactions
  answers: "Answers",
  answer: "Your answer",
  choose: "Choose",
  chooseDate: "Choose a date",
  choiceFailed: "Your choice was not sent. Please choose again.",
  answeredElsewhere: (title: string) => `Answered in another tab: ${title}`,
  timeZone: (zone: string) => `Dates in the time zone ${zone.replaceAll("_", " ")}`,
  react: "React",
  reacted: (emoji: string) => `You reacted with ${emoji}`,
  reactionRemoved: "Reaction removed",
  closeOverlay: "Close",
  closeProblem: "Close this note",

  // Connection, limits and checks
  offline: "You are offline. Messages go out when you are back.",
  reconnecting: "Reconnecting…",
  connected: "Connected again",
  verifying: "Checking your request with Cloudflare Turnstile.",
  turnstileChecked: "Checked by Cloudflare Turnstile",
  turnstileTerms: "Privacy terms",
  turnstilePrivacy: "Cloudflare's privacy terms",
  limited: (wait: number) =>
    `Too many messages at once. You can go on in ${wait > 90 ? `${Math.ceil(wait / 60)} minutes` : seconds(wait)}.`,
  counter: (used: number, limit: number) => `${used.toLocaleString("en")} / ${limit.toLocaleString("en")}`,
  tooLong: (extra: number) =>
    `Your message is ${extra === 1 ? "1 character" : `${extra.toLocaleString("en")} characters`} too long.`,

  // Notices
  tryAgain: "Try again",
  checking: "Checking…",
  outdated: "This chat has been updated. Please refresh the page to go on.",
  memoryOnly: "Your browser does not let us save this chat. It may end when you refresh or leave this page.",
  resetIncomplete: "Your last chat is cleared here, but it is not closed on our side yet.",
  ended: { expired: "Your previous chat has expired.", revoked: "Your previous chat has ended." },
  endedAsk: "Your message is not sent yet. Sending it starts a new chat.",
  endedSend: "Send in a new chat",
  endedKeep: "Keep as a draft",
  /** Another tab has started the next chat already. */
  endedAskHere: "Your message is not sent yet. Sending it adds it to this chat.",
  endedSendHere: "Send in this chat",
  endedSeen: "OK",
  /** In an outdated version, which sends and stores nothing any more. */
  endedCopy: "Your message is not sent. Copy it before you refresh the page.",

  // Menu
  newChat: "Start new chat",
  sound: "Sound for new messages",
  resetTitle: "Start a new chat?",
  resetText: "This chat disappears from this browser and cannot be opened again.",
  cancel: "Cancel",
};
