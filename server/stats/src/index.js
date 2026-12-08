// Cloudflare Worker entry point. Only the default export is allowed here: the Workers
// runtime treats every named export of the main module as an entrypoint.
import { handle } from "./handler.js";

export default {
  fetch(request, env) {
    return handle(request, env, Date.now());
  },
};
