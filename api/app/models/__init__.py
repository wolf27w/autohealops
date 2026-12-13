# -*- coding: utf-8 -*-
"""模型汇总导入：确保 Base.metadata 包含所有表（alembic 自动生成 migration 用）"""
from app.models.agent_session import DiagnosisMessage, DiagnosisSession
from app.models.agent_endpoint import AgentEndpoint
from app.models.ai_feedback import AiFeedback
from app.models.ai_model import AICallLog, AIModelConfig
from app.models.ai_usage import AIUsageLog
from app.models.im_group import IMGroup
from app.models.in_app_message import InAppMessage
from app.models.resource_alert_rule import ResourceAlertRule
from app.models.db_metric_snapshot import DBMetricSnapshot
from app.models.host import Host
from app.models.host_group import HostGroup, HostGroupMember
from app.models.host_session import HostSession, HostSessionChunk
from app.models.host_command_audit import HostCommandAudit
from app.models.host_credential import HostCredential
from app.models.alert import Alert, AlertComment
from app.models.alert_silence import AlertInhibition, AlertSilence
from app.models.alert_policy import AlertPolicy
from app.models.approval import Approval
from app.models.approval_flow import ApprovalFlow, DEFAULT_FLOW_NAME, DEFAULT_FLOW_NODES
from app.models.audit import AuditRecord
from app.models.consistency import IdempotencyKey, OutboxEvent
from app.models.batch import BatchOperation, BatchOperationItem
from app.models.cluster import Cluster
from app.models.code_repo import CodeRepository, SecurityScanTask
from app.models.custom_task import CustomTask, CustomTaskLog
from app.models.db_connection import DBConnection
from app.models.db_sync_task import DBSyncTask
from app.models.vm_app import VmApp
from app.models.db_approval import DbApprovalPolicy, DbApprovalRequest
from app.models.decision import DecisionPolicy, DecisionResult
from app.models.diagnosis import AIDiagnosisResult, DiagnosisFailure
from app.models.diagnostic import DiagnosticReport, DiagnosticTask
from app.models.execution import ExecutionLog
from app.models.finding import Finding
from app.models.k8s_event import K8sEvent
from app.models.knowledge import KnowledgeEntry
from app.models.log_alert_rule import LogAlertRule
from app.models.log_source import LogSource
from app.models.monitor_source import MonitorSource
from app.models.notification import NotificationConfig, NotificationLog
from app.models.on_duty import Holiday, OnDutySchedule
from app.models.duty_override import DutyOverride
from app.models.permission import AlertSubscription, UserClusterPermission, UserDBConnection
from app.models.project import (
    Project, ProjectAppEnv, ProjectClusterNS, ProjectDBConnection, ProjectHost, UserProjectPermission,
)
from app.models.application import Application
from app.models.diagnosis_run import AgentStep, DiagnosisRun
from app.models.pod_metric import PodMetric
from app.models.prompt import PromptTemplate, PromptVersion, PromptSuggestion
from app.models.repair_plan import RepairPlan
from app.models.resource import QuotaSnapshot, ResourceSnapshot
from app.models.resource_governance import ResourceGovernance
from app.models.report_schedule import ReportSchedule
from app.models.release import JenkinsInstance, ReleaseBuild, ReleaseMapping, UserJenkinsToken
from app.models.self_heal_rule import SelfHealRule
from app.models.slow_sql import SlowSQLRecord
from app.models.slow_sql_event import SlowSQLEvent
from app.models.slow_sql_full_text import SlowSQLFullText
from app.models.slow_sql_tag import SlowSQLTag
from app.models.sql_task import SqlTask
from app.models.db_group import DbGroup
from app.models.stats import AIEffectivenessStat, ModelAccuracyStat
from app.models.system_setting import SystemSetting
from app.models.task import Task, TaskAuditLog
from app.models.ticket import Ticket, TicketComment
from app.models.user import Role, User
from app.models.verification import RepairVerification
from app.models.decision_score import DecisionScore

__all__ = [
    "DiagnosisSession",
    "DiagnosisMessage",
    "AiFeedback",
    "Cluster",
    "Alert",
    "AlertComment",
    "AlertSilence",
    "AlertInhibition",
    "AlertPolicy",
    "Task",
    "TaskAuditLog",
    "Approval",
    "ApprovalFlow",
    "DEFAULT_FLOW_NAME",
    "DEFAULT_FLOW_NODES",
    "NotificationConfig",
    "NotificationLog",
    "InAppMessage",
    "IMGroup",
    "ResourceAlertRule",
    "DBMetricSnapshot",
    "Holiday",
    "OnDutySchedule",
    "DutyOverride",
    "UserClusterPermission",
    "UserDBConnection",
    "AlertSubscription",
    "Project",
    "ProjectClusterNS",
    "ProjectDBConnection",
    "UserProjectPermission",
    "PodMetric",
    "DecisionPolicy",
    "DecisionResult",
    "BatchOperation",
    "BatchOperationItem",
    "CustomTask",
    "CustomTaskLog",
    "ResourceSnapshot",
    "QuotaSnapshot",
    "ResourceGovernance",
    "ReportSchedule",
    "JenkinsInstance",
    "ReleaseMapping",
    "ReleaseBuild",
    "UserJenkinsToken",
    "SelfHealRule",
    "SlowSQLRecord",
    "SlowSQLEvent",
    "SlowSQLFullText",
    "SlowSQLTag",
    "SqlTask",
    "DbGroup",
    "HostGroup",
    "HostGroupMember",
    "HostCommandAudit",
    "HostCredential",
    "KnowledgeEntry",
    "LogAlertRule",
    "LogSource",
    "AuditRecord",
    "User",
    "Role",
    "AIModelConfig",
    "AICallLog",
    "AIUsageLog",
    "PromptTemplate",
    "PromptVersion",
    "AIDiagnosisResult",
    "DiagnosisFailure",
    "DiagnosticTask",
    "DiagnosticReport",
    "DBConnection",
    "DBSyncTask",
    "VmApp",
    "DbApprovalPolicy",
    "DbApprovalRequest",
    "K8sEvent",
    "RepairPlan",
    "ExecutionLog",
    "RepairVerification",
    "DecisionScore",
    "DiagnosisRun",
    "AgentStep",
    "AIEffectivenessStat",
    "ModelAccuracyStat",
    "SystemSetting",
    "Ticket",
    "TicketComment",
    "CodeRepository",
    "SecurityScanTask",
]
