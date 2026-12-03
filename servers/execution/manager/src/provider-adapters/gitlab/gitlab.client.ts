import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';

export interface GitLabConnection {
  readonly baseUrl: string;
  readonly token: string;
}

export interface GitLabVariableInput {
  readonly key: string;
  readonly value: string;
  readonly variable_type?: 'env_var' | 'file';
}

export interface GitLabPipelineResponse {
  readonly id: number;
  readonly project_id?: number;
  readonly status: string;
  readonly ref?: string;
  readonly web_url?: string;
  readonly created_at?: string;
  readonly updated_at?: string;
}

export interface GitLabBridgeResponse {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly downstream_pipeline?: GitLabPipelineResponse | null;
}

export interface GitLabJobResponse {
  readonly id: number;
  readonly name: string;
  readonly stage: string;
  readonly status: string;
  readonly started_at?: string | null;
  readonly finished_at?: string | null;
  readonly failure_reason?: string | null;
}

export interface GitLabVariableResponse {
  readonly key: string;
  readonly value: string;
}

export class GitLabHttpError extends Error {
  constructor(
    readonly status: number,
    readonly responseBody: string,
  ) {
    super(`GitLab API returned HTTP ${status}: ${responseBody}`);
    this.name = 'GitLabHttpError';
  }

  get isTransient(): boolean {
    return (
      this.status === 429 ||
      this.status === 500 ||
      this.status === 502 ||
      this.status === 503 ||
      this.status === 504
    );
  }
}

export class GitLabTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitLabTransportError';
  }
}

export interface IGitLabClient {
  getProject(
    conn: GitLabConnection,
    project: string,
    signal?: AbortSignal,
  ): Promise<void>;
  triggerPipeline(
    conn: GitLabConnection,
    project: string,
    ref: string,
    variables: readonly GitLabVariableInput[],
    signal?: AbortSignal,
  ): Promise<GitLabPipelineResponse>;
  findPipelinesByExecutionId(
    conn: GitLabConnection,
    project: string,
    executionId: string,
    since: Date,
    signal?: AbortSignal,
  ): Promise<GitLabPipelineResponse[]>;
  getPipeline(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<GitLabPipelineResponse>;
  listBridges(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<GitLabBridgeResponse[]>;
  listJobs(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<GitLabJobResponse[]>;
  getJobTrace(
    conn: GitLabConnection,
    project: string,
    jobId: number,
    signal?: AbortSignal,
  ): Promise<string>;
  cancelPipeline(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<void>;
}

@Injectable()
export default class GitLabClient implements IGitLabClient {
  private readonly timeoutMs: number;

  constructor(@Inject(CONFIG_SERVICE) config: IConfig) {
    this.timeoutMs = Math.max(
      10_000,
      config.getExecutions().observeTimeoutSec * 1000,
    );
  }

  async getProject(
    conn: GitLabConnection,
    project: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.requestJson<unknown>(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}`,
      { method: 'GET' },
      signal,
    );
  }

  async triggerPipeline(
    conn: GitLabConnection,
    project: string,
    ref: string,
    variables: readonly GitLabVariableInput[],
    signal?: AbortSignal,
  ): Promise<GitLabPipelineResponse> {
    return this.requestJson<GitLabPipelineResponse>(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}/pipeline`,
      {
        method: 'POST',
        body: JSON.stringify({ ref, variables }),
      },
      signal,
    );
  }

  async findPipelinesByExecutionId(
    conn: GitLabConnection,
    project: string,
    executionId: string,
    since: Date,
    signal?: AbortSignal,
  ): Promise<GitLabPipelineResponse[]> {
    const encodedProj = encodeURIComponent(project);
    const perPage = 20;
    const maxPages = 10;
    const matched: GitLabPipelineResponse[] = [];

    for (let page = 1; page <= maxPages; page += 1) {
      const params = new URLSearchParams({
        updated_after: since.toISOString(),
        per_page: String(perPage),
        page: String(page),
        order_by: 'id',
        sort: 'desc',
      });
      const candidates = await this.requestJson<GitLabPipelineResponse[]>(
        conn,
        `/api/v4/projects/${encodedProj}/pipelines?${params.toString()}`,
        { method: 'GET' },
        signal,
      );

      for (const candidate of candidates) {
        const vars = await this.requestJson<GitLabVariableResponse[]>(
          conn,
          `/api/v4/projects/${encodedProj}/pipelines/${candidate.id}/variables`,
          { method: 'GET' },
          signal,
        );
        if (
          vars.some(
            (v) => v.key === 'DTAAS_EXECUTION_ID' && v.value === executionId,
          )
        ) {
          matched.push(candidate);
        }
      }

      if (candidates.length < perPage) {
        break;
      }
    }
    return matched;
  }

  async getPipeline(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<GitLabPipelineResponse> {
    return this.requestJson<GitLabPipelineResponse>(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}/pipelines/${pipelineId}`,
      { method: 'GET' },
      signal,
    );
  }

  async listBridges(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<GitLabBridgeResponse[]> {
    return this.requestJson<GitLabBridgeResponse[]>(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}/pipelines/${pipelineId}/bridges`,
      { method: 'GET' },
      signal,
    );
  }

  async listJobs(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<GitLabJobResponse[]> {
    return this.requestJson<GitLabJobResponse[]>(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}/pipelines/${pipelineId}/jobs?include_retried=true`,
      { method: 'GET' },
      signal,
    );
  }

  async getJobTrace(
    conn: GitLabConnection,
    project: string,
    jobId: number,
    signal?: AbortSignal,
  ): Promise<string> {
    return this.requestText(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}/jobs/${jobId}/trace`,
      signal,
    );
  }

  async cancelPipeline(
    conn: GitLabConnection,
    project: string,
    pipelineId: number,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.requestJson<unknown>(
      conn,
      `/api/v4/projects/${encodeURIComponent(project)}/pipelines/${pipelineId}/cancel`,
      { method: 'POST' },
      signal,
    );
  }

  private composeSignal(external?: AbortSignal): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    return external
      ? AbortSignal.any([external, timeoutSignal])
      : timeoutSignal;
  }

  private async requestJson<T>(
    conn: GitLabConnection,
    apiPath: string,
    init: { method: string; body?: string },
    externalSignal?: AbortSignal,
  ): Promise<T> {
    const res = await this.doFetch(conn, apiPath, init, externalSignal);
    return (await res.json()) as T;
  }

  private async requestText(
    conn: GitLabConnection,
    apiPath: string,
    externalSignal?: AbortSignal,
  ): Promise<string> {
    const res = await this.doFetch(
      conn,
      apiPath,
      { method: 'GET' },
      externalSignal,
    );
    return res.text();
  }

  private async doFetch(
    conn: GitLabConnection,
    apiPath: string,
    init: { method: string; body?: string },
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const base = conn.baseUrl.replace(/\/+$/, '');
    const url = `${base}${apiPath}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method,
        headers: {
          'PRIVATE-TOKEN': conn.token,
          ...(init.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
        },
        body: init.body,
        signal: this.composeSignal(externalSignal),
      });
    } catch (error: unknown) {
      if (externalSignal?.aborted) {
        const abortErr = new Error('GitLab request aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      throw new GitLabTransportError(describeError(error));
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new GitLabHttpError(res.status, text);
    }
    return res;
  }
}
