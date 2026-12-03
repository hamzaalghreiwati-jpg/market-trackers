// Scheduled refresh for the "congress" job. The schedule is set in netlify.toml.
import { scheduledHandler } from '../../src/netlify.mjs';

export default scheduledHandler('congress');
