export type AuthType = 'token' | 'ssh' | 'basic'
export type TaskType = 'sast' | 'sca' | 'plugin_upgrade'
export type TargetEnv = 'test' | 'staging' | 'sandbox'

export interface CodeRepository {
  id: number
  project_id: number
  name: string
  repo_url: string
  default_branch: string
  auth_type: AuthType | string
  has_credential: boolean
  last_scan_status: string | null
  last_scan_at: string | null
  created_at: string | null
}

export interface SecurityScanTask {
  id: number
  repo_id: number
  project_id: number
  task_type: TaskType | string
  target_plugin: string
  target_version: string
  work_branch: string
  status: string
  sbom_json?: string | null
  report_json?: string | null
  pr_url?: string | null
  created_by: number
  created_at: string | null
  finished_at: string | null
}

export interface RepoFormValues {
  project_id?: number
  name: string
  repo_url: string
  default_branch: string
  auth_type: AuthType
  credential?: string
}

export interface TaskFormValues {
  repo_id: number
  task_type: TaskType
  target_plugin?: string
  target_version?: string
  work_branch?: string
  target_env?: TargetEnv
}
