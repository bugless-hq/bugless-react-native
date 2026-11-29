import {createHash} from 'node:crypto';
import {createServer} from 'node:http';

const rejectedDrafts = new Set();

createServer(async (incoming, outgoing) => {
  function send(status, payload, evidence = {}) {
    console.log(JSON.stringify({status, ...evidence}));
    outgoing.writeHead(status, {'Content-Type': 'application/json'});
    outgoing.end(JSON.stringify(payload));
  }

  if (incoming.method !== 'POST' || incoming.url !== '/api/reports') {
    send(404, {code: 'resource_not_found'});
    return;
  }
  if (incoming.headers['x-zerobugs-project-key'] !== 'synthetic-fixture-token' ||
      incoming.headers.authorization || incoming.headers.cookie) {
    send(403, {code: 'project_key_invalid'});
    return;
  }

  try {
    const request = new Request('http://127.0.0.1/api/reports', {
      method: 'POST', headers: incoming.headers, body: incoming, duplex: 'half',
    });
    const form = await request.formData();
    const description = form.get('description');
    const platform = form.get('platform');
    const category = form.get('report_type');
    if (typeof description !== 'string' || !description.trim() ||
        !['ios', 'android'].includes(platform) || !['bug', 'suggestion', 'question'].includes(category) ||
        form.get('app_version') !== '1.0.0' ||
        [...form.keys()].some(key => !['description', 'platform', 'report_type', 'app_version', 'user_email', 'screenshots'].includes(key))) {
      send(400, {code: 'invalid_request'});
      return;
    }

    const screenshotHashes = [];
    for (const file of form.getAll('screenshots')) {
      if (!(file instanceof File) || !file.type.startsWith('image/')) {
        send(415, {code: 'unsupported_file_type'});
        return;
      }
      screenshotHashes.push(createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex'));
    }
    const draftHash = createHash('sha256').update(JSON.stringify([description, form.get('user_email')])).digest('hex');
    const evidence = {platform, category, draftHash, screenshotHashes};
    // Give the fixture time to display progress before returning a result.
    await new Promise(resolve => setTimeout(resolve, 1400));
    if (description.startsWith('Simulate rejection') && !rejectedDrafts.has(draftHash)) {
      rejectedDrafts.add(draftHash);
      send(403, {code: 'project_key_invalid'}, evidence);
    } else if (description === 'Simulate rate limit') {
      send(429, {code: 'rate_limited'}, evidence);
    } else {
      send(201, {reportId: '9007199254740993'}, evidence);
    }
  } catch {
    send(400, {code: 'invalid_request'});
  }
}).listen(43861, '127.0.0.1', () => {
  console.log('Synthetic ingestion listening on 127.0.0.1:43861');
});
