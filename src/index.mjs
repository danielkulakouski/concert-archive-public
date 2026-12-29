import pilot from './pilot.mjs';
import archive from './archive.mjs';
export default {fetch(request,env,ctx) {
  return new URL(request.url).pathname.startsWith('/api/') ? archive.fetch(request,env,ctx) : pilot.fetch(request,env,ctx);
}};

