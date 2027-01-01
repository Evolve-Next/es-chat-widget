/** The Visitor socket of the contract, over Socket.IO: namespace `/webchat`, WebSocket first, then long-polling. */
import { io } from "socket.io-client";

import type { OpenSocket } from "../conversation/ports";
import type { Failure } from "./visitor";
import { NO_ANSWER, readFailure } from "./visitor";

const status = (data: unknown): number => {
  const value = typeof data === "object" && data !== null ? (data as { status?: unknown }).status : null;
  return typeof value === "number" ? value : 0;
};

export const socketIoSocket =
  (apiBase: string, widgetKey: string): OpenSocket =>
  (secret, events) => {
    const socket = io(`${new URL(apiBase).origin}/webchat`, {
      path: "/socket.io",
      auth: { widget_key: widgetKey, visitor_secret: secret },
      transports: ["websocket", "polling"],
      tryAllTransports: true,
      // The conversation decides when to connect again, and with what
      reconnection: false,
      forceNew: true,
    });
    let wasConnected = false;
    let wasRefused = false;
    const refused = (failure: Failure) => {
      if (!wasRefused) events.refused(failure);
      wasRefused = true;
    };
    socket.on("connect", () => {
      wasConnected = true;
      events.connected();
    });
    socket.on("connect_error", (error: Error & { data?: unknown }) => {
      // Without a code nobody refused: the API was not reached
      const code = status(error.data);
      refused(code ? readFailure(code, error.data) : NO_ANSWER);
    });
    socket.on("disconnect", (reason) => {
      // The one reason by which the contract tells a full conversation from a deployment or the network
      if (wasConnected) events.lost(reason === "io server disconnect");
      // The transport was there, and broke before the namespace answered: `connect_error` does not come then
      else refused(NO_ANSWER);
    });
    socket.onAny((_name: string, frame: unknown) => events.frame(frame));
    return {
      send: (frame) => void socket.emit(frame.event, frame),
      close() {
        socket.off();
        socket.offAny();
        socket.disconnect();
      },
    };
  };
