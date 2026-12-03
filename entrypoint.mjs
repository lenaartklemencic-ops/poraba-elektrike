import { WorkerEntrypoint } from 'cloudflare:workers';
import worker, { readDashboardYesterday } from './worker.mjs';

export default class ElectricityWorker extends WorkerEntrypoint {
  fetch(request) {
    return worker.fetch(request, this.env, this.ctx);
  }

  scheduled(controller) {
    return worker.scheduled(controller, this.env);
  }

  yesterday() {
    return readDashboardYesterday(this.env);
  }
}
