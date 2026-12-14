import { useState } from 'react'
import { Button, Descriptions, Divider, Drawer, Input, List, Tag, message } from 'antd'
import type { ApprovalDetailData, TicketDetail } from '../../types'
import { BIZ_LABEL, STATUS_META, prettyJson } from './constants'

interface DetailDrawerProps {
  detailKind: 'approval' | 'ticket' | null
  approvalDetail: ApprovalDetailData | null
  ticketDetail: TicketDetail | null
  loading: boolean
  onClose: () => void
  onAddComment: (content: string) => Promise<void>
}

export default function DetailDrawer({
  detailKind, approvalDetail, ticketDetail, loading, onClose, onAddComment,
}: DetailDrawerProps) {
  const [commentText, setCommentText] = useState('')
  const [commenting, setCommenting] = useState(false)

  return (
    <Drawer
      title={detailKind === 'approval' ? `审批详情 #${approvalDetail?.approval?.id ?? ''}` : `工单详情 ${ticketDetail?.ticket?.ticket_no ?? ''}`}
      open={detailKind !== null}
      onClose={onClose}
      width={620}
      loading={loading}
    >
      {detailKind === 'approval' && approvalDetail?.approval && (
        <Descriptions column={1} bordered size="small">
          <Descriptions.Item label="类型">{BIZ_LABEL[approvalDetail.approval.biz_type || ''] || approvalDetail.approval.biz_type}</Descriptions.Item>
          <Descriptions.Item label="动作">{approvalDetail.approval.action || '-'}</Descriptions.Item>
          <Descriptions.Item label="状态">{STATUS_META[approvalDetail.approval.status]?.label || approvalDetail.approval.status}</Descriptions.Item>
          <Descriptions.Item label="申请人">{approvalDetail.approval.requested_by || '-'}</Descriptions.Item>
          <Descriptions.Item label="申请说明">{approvalDetail.approval.comments || '-'}</Descriptions.Item>
          <Descriptions.Item label="目标参数">
            <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 12 }}>{prettyJson(approvalDetail.approval.target)}</pre>
          </Descriptions.Item>
          <Descriptions.Item label="执行结果">
            <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 12 }}>{approvalDetail.approval.result || '-'}</pre>
          </Descriptions.Item>
        </Descriptions>
      )}
      {detailKind === 'ticket' && ticketDetail?.ticket && (
        <>
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="工单号">{ticketDetail.ticket.ticket_no}</Descriptions.Item>
            <Descriptions.Item label="标题">{ticketDetail.ticket.title}</Descriptions.Item>
            <Descriptions.Item label="状态">{STATUS_META[ticketDetail.ticket.status]?.label || ticketDetail.ticket.status}</Descriptions.Item>
            <Descriptions.Item label="处理人">{ticketDetail.ticket.assignee_name || '-'}</Descriptions.Item>
            <Descriptions.Item label="描述">
              <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>{ticketDetail.ticket.description || '-'}</pre>
            </Descriptions.Item>
          </Descriptions>
          <Divider orientation="left" style={{ marginTop: 16, marginBottom: 8, fontSize: 13 }}>引用与处理记录</Divider>
          <List
            size="small"
            locale={{ emptyText: '暂无引用或处理记录' }}
            dataSource={ticketDetail.comments || []}
            renderItem={(c) => (
              <List.Item style={{ padding: '6px 0' }}>
                <div style={{ width: '100%' }}>
                  <div style={{ fontSize: 12, color: 'var(--faint)', marginBottom: 2 }}>
                    <b>{c.username || '系统'}</b> · {c.created_at}
                    {c.type === 'action' && <Tag style={{ marginLeft: 6 }}>系统留痕</Tag>}
                  </div>
                  <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>{c.content}</pre>
                </div>
              </List.Item>
            )}
          />
          {ticketDetail.ticket.status === 'open' && (
            <div style={{ marginTop: 12, color: 'var(--faint)', fontSize: 12 }}>
              请先点击「接单」受理该工单后，再添加引用或处理说明。
            </div>
          )}
          {ticketDetail.ticket.status === 'processing' && (
            <div style={{ marginTop: 12 }}>
              <Input.TextArea
                rows={3}
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="添加引用（如日志片段、诊断结论、关联单号）或处理说明..."
              />
              <div style={{ marginTop: 8, textAlign: 'right' }}>
                <Button
                  type="primary"
                  size="small"
                  loading={commenting}
                  disabled={!commentText.trim()}
                  onClick={async () => {
                    setCommenting(true)
                    try {
                      await onAddComment(commentText.trim())
                      setCommentText('')
                      message.success('已添加引用/处理说明')
                    } catch (e: unknown) {
                      message.error(e instanceof Error ? e.message : '添加失败')
                    } finally {
                      setCommenting(false)
                    }
                  }}
                >
                  添加引用 / 留言
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </Drawer>
  )
}
