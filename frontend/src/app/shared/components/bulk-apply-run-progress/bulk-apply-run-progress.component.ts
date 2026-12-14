import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { BulkApplyService } from '@app/services/bulk-apply.service';
import { ToastService } from '@app/services/toast.service';
import { BulkApplyRowDto, BulkApplyRunDto } from '@app/models/bulk-apply.model';

const POLL_MS = 1500;

@Component({
  selector: 'app-bulk-apply-run-progress',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (run(); as r) {
      <section class="run-card">
        <div class="run-head">
          <div>
            <h2>Batch {{ statusLabel(r.status) }}</h2>
            <p class="run-hint">
              {{ r.processedRows }} / {{ r.totalRows }} processed · {{ r.sentCount }} sent ·
              {{ r.failedCount }} failed · {{ r.skippedCount }} skipped
            </p>
          </div>
          <div class="run-actions">
            @if (!runFinished()) {
              <button type="button" class="btn btn-ghost sm" (click)="cancelRun()" [disabled]="cancelling() || r.cancelRequested">
                {{ r.cancelRequested || cancelling() ? 'Cancelling…' : 'Cancel' }}
              </button>
            } @else {
              @if (failedRows() > 0) {
                <button type="button" class="btn btn-primary sm" (click)="retryFailed()" [disabled]="retrying()">
                  {{ retrying() ? 'Retrying…' : 'Retry ' + failedRows() + ' failed' }}
                </button>
              }
              <button type="button" class="btn btn-ghost sm" (click)="goKanban()">Open kanban</button>
              <button type="button" class="btn btn-ghost sm" (click)="closed.emit()">{{ closeLabel() }}</button>
            }
          </div>
        </div>

        <div class="run-progress">
          <div class="run-bar" [style.width.%]="progressPct()"></div>
        </div>

        @if (r.cancelRequested && !runFinished()) {
          <div class="run-alert warn">
            Cancellation requested — the batch will stop after the current row finishes.
          </div>
        }

        @if (stalled() && !runFinished() && !r.cancelRequested) {
          <div class="run-alert warn">
            This run has not progressed for a while — the Gmail call may be stuck.
            Cancel it and start a new batch (no emails after the current row will be sent).
          </div>
        }

        @if (r.errorMessage) {
          <div class="run-alert err">{{ r.errorMessage }}</div>
        }

        <div class="run-rows">
          @for (row of r.rows; track row.id) {
            <div class="run-row">
              <span class="dot" [ngClass]="'status-' + (row.status || 'pending')"></span>
              <span class="co">{{ row.companyName }}</span>
              <span class="em">{{ row.recipientEmail || '—' }}</span>
              <span class="st">{{ statusLabel(row.status) }}</span>
              @if (row.errorMessage) {
                <span class="err-msg" [title]="row.errorMessage">{{ row.errorMessage }}</span>
              } @else {
                <span></span>
              }
              @if (row.applicationId) {
                <button type="button" class="link-btn" (click)="openApplication(row)">View</button>
              }
            </div>
          }
        </div>
      </section>
    } @else {
      <section class="run-card">
        <p class="run-hint">Loading run…</p>
      </section>
    }
  `,
  styles: [`
    .run-card {
      background: var(--surface, var(--bg-2));
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
      margin-bottom: 18px;
    }
    .run-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
      flex-wrap: wrap;
      h2 { margin: 0 0 4px; font-size: 16px; font-weight: 700; }
    }
    .run-hint {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-3);
    }
    .run-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .run-progress {
      height: 8px;
      border-radius: 999px;
      background: var(--bg);
      border: 1px solid var(--border);
      overflow: hidden;
      margin-bottom: 14px;
    }
    .run-bar {
      height: 100%;
      background: var(--accent-text, var(--accent));
      transition: width 0.3s ease;
    }
    .run-alert {
      padding: 9px 12px;
      border-radius: 8px;
      font-size: 12.5px;
      margin-bottom: 12px;
      &.warn {
        background: rgba(245, 158, 11, 0.12);
        border: 1px solid rgba(245, 158, 11, 0.35);
        color: var(--text-1);
      }
      &.err {
        background: rgba(239, 68, 68, 0.1);
        border: 1px solid rgba(239, 68, 68, 0.3);
        color: #b91c1c;
      }
    }
    .run-rows {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 420px;
      overflow-y: auto;
    }
    .run-row {
      display: grid;
      grid-template-columns: 12px 1.2fr 1.4fr 90px 2fr auto;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      font-size: 12.5px;
      border-radius: 8px;
      border: 1px solid var(--border);
      .co { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .em, .st { color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .err-msg { color: #b91c1c; font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      @media (max-width: 720px) {
        grid-template-columns: 12px 1fr auto;
        .em, .err-msg { display: none; }
      }
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--text-4, #cbd5e1);
      &.status-pending { background: #cbd5e1; }
      &.status-sending { background: #3b82f6; animation: runPulse 1s infinite; }
      &.status-sent { background: #22c55e; }
      &.status-failed { background: #ef4444; }
      &.status-skipped { background: #f59e0b; }
    }
    @keyframes runPulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.4; }
    }
    .link-btn {
      border: none;
      background: none;
      color: var(--accent-text, var(--accent));
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 6px;
      &:hover { text-decoration: underline; }
    }
  `],
})
export class BulkApplyRunProgressComponent {
  private readonly bulkSvc = inject(BulkApplyService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly runId = input.required<string>();
  readonly closeLabel = input<string>('Back to queue');
  readonly closed = output<void>();
  readonly finished = output<BulkApplyRunDto>();

  readonly run = signal<BulkApplyRunDto | null>(null);
  readonly stalled = signal(false);
  readonly cancelling = signal(false);
  readonly retrying = signal(false);

  private pollHandle: ReturnType<typeof setTimeout> | null = null;
  private lastProcessed = -1;
  private lastProgressAt = 0;
  private notifiedFinishForId: string | null = null;

  readonly progressPct = computed(() => {
    const r = this.run();
    if (!r || r.totalRows === 0) return 0;
    return Math.round((r.processedRows / r.totalRows) * 100);
  });

  readonly runFinished = computed(() => {
    const s = this.run()?.status;
    return s === 'completed' || s === 'failed' || s === 'cancelled';
  });

  readonly failedRows = computed(() =>
    (this.run()?.rows ?? []).filter(row => row.status === 'failed').length,
  );

  constructor() {
    this.destroyRef.onDestroy(() => this.stopPolling());
    effect(() => {
      const id = this.runId();
      this.stopPolling();
      this.run.set(null);
      this.stalled.set(false);
      this.cancelling.set(false);
      this.lastProcessed = -1;
      this.lastProgressAt = Date.now();
      this.notifiedFinishForId = null;
      if (id) {
        void this.startMonitoring(id);
      }
    });
  }

  private async startMonitoring(id: string): Promise<void> {
    await this.refreshRun(id);
    if (!this.runFinished() && this.runId() === id) {
      this.schedulePoll(id);
    }
  }

  private schedulePoll(id: string): void {
    this.stopPolling();
    if (this.runFinished() || this.runId() !== id) return;
    this.pollHandle = setTimeout(async () => {
      await this.refreshRun(id);
      this.schedulePoll(id);
    }, POLL_MS);
  }

  private stopPolling(): void {
    if (this.pollHandle) {
      clearTimeout(this.pollHandle);
      this.pollHandle = null;
    }
  }

  async refreshRun(id = this.runId()): Promise<void> {
    if (!id) return;
    try {
      const res = await this.bulkSvc.getRun(id);
      if (res.success && res.data && this.runId() === id) {
        const next = res.data;
        if (next.status === 'running' || next.status === 'pending') {
          if (next.processedRows !== this.lastProcessed) {
            this.lastProcessed = next.processedRows;
            this.lastProgressAt = Date.now();
            this.stalled.set(false);
          } else if (this.lastProgressAt > 0 && Date.now() - this.lastProgressAt > 45_000) {
            this.stalled.set(true);
          }
        }
        this.run.set(next);
        if (
          (next.status === 'completed' || next.status === 'failed' || next.status === 'cancelled') &&
          this.notifiedFinishForId !== next.id
        ) {
          this.notifiedFinishForId = next.id;
          this.finished.emit(next);
        }
      }
    } catch {
      /* transient poll failure — try again next tick */
    }
  }

  async cancelRun(): Promise<void> {
    const id = this.runId();
    if (!id) return;
    this.cancelling.set(true);
    try {
      await this.bulkSvc.cancel(id);
      this.toast.success('Cancellation requested — stopping after the current row');
      await this.refreshRun(id);
      if (!this.runFinished()) this.schedulePoll(id);
    } catch (e: unknown) {
      const msg = (e as { error?: { message?: string }; message?: string })?.error?.message
        ?? (e as { message?: string })?.message;
      this.toast.error(msg || 'Could not cancel');
    } finally {
      this.cancelling.set(false);
    }
  }

  async retryFailed(): Promise<void> {
    const id = this.runId();
    if (!id) return;
    this.retrying.set(true);
    try {
      const res = await this.bulkSvc.retryFailed(id);
      if (!res.success) {
        this.toast.error(res.message || 'Could not retry the failed rows');
        return;
      }
      this.toast.success('Retrying failed rows…');
      this.lastProcessed = -1;
      this.lastProgressAt = Date.now();
      this.stalled.set(false);
      this.notifiedFinishForId = null;
      this.run.set(res.data ?? this.run());
      await this.refreshRun(id);
      if (!this.runFinished()) this.schedulePoll(id);
    } catch (e: unknown) {
      const msg = (e as { error?: { message?: string }; message?: string })?.error?.message
        ?? (e as { message?: string })?.message;
      this.toast.error(msg || 'Could not retry the failed rows');
    } finally {
      this.retrying.set(false);
    }
  }

  statusLabel(s: string): string {
    switch (s) {
      case 'pending': return 'Queued';
      case 'running': return 'Sending';
      case 'sending': return 'Sending';
      case 'sent': return 'Sent';
      case 'failed': return 'Failed';
      case 'skipped': return 'Skipped';
      case 'completed': return 'Completed';
      case 'cancelled': return 'Cancelled';
      default: return s;
    }
  }

  openApplication(row: BulkApplyRowDto): void {
    if (row.applicationId) void this.router.navigate(['/applications', row.applicationId]);
  }

  goKanban(): void {
    void this.router.navigate(['/applications/kanban']);
  }
}
