// Container health check, per role. Web: the health endpoint (which is not healthy with a bad
// configuration). Worker: its own endpoint, which only listens when QUIET_WHEN_IDLE is on; otherwise
// there is nothing to ask and the container counts as healthy while the process runs.
const role = process.env.SOLARHR_ROLE || 'web';
let url;
if (role === 'worker') {
  if (process.env.QUIET_WHEN_IDLE !== 'true') process.exit(0);
  url = `http://127.0.0.1:${process.env.WORKER_PORT || 8080}/health`;
} else {
  url = `http://127.0.0.1:${process.env.PORT || 3000}/api/health`;
}
fetch(url).then(
  (response) => process.exit(response.ok ? 0 : 1),
  () => process.exit(1),
);
