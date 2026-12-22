import { useEffect, useState } from 'react'
import type { AppSettings, Locale, McpServerConfig, McpServerRuntimeState, McpTerminalShell } from '@shared/types'
import { getDefaultMcpShell } from '@shared/mcp-utils'
import { t } from '@shared/i18n'
import { useAppStore } from '../../store/useAppStore'
import type { AritsiaBridge } from '@shared/bridge-types'

type Inspection = Awaited<ReturnType<NonNullable<AritsiaBridge['mcp']['inspectMcpb']>>>

export function useMcpSettings(settings: AppSettings, locale: Locale) {
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showToast = useAppStore((s) => s.showToast)
  const defaultPlatformShell = getDefaultMcpShell(window.aritsia.platform)
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>(() =>
    settings.mcpServers.map((srv) => ({
      ...srv,
      env: srv.env?.length ? srv.env : [{ id: `env_init_${srv.id}`, key: '', value: '' }]
    }))
  )
  const [expandedMcpId, setExpandedMcpId] = useState<string>('')
  const [mcpStates, setMcpStates] = useState<Record<string, McpServerRuntimeState>>({})
  const [availableShells, setAvailableShells] = useState<McpTerminalShell[]>([defaultPlatformShell])
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null)
  const [importingMcpb, setImportingMcpb] = useState(false)
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null)
  const [pendingMcpbInspect, setPendingMcpbInspect] = useState<{ filePath: string; info: Inspection } | null>(null)

  useEffect(() => {
    void window.aritsia.mcp
      .listStates()
      .then((list) => {
        const map: Record<string, McpServerRuntimeState> = {}
        for (const st of list) map[st.serverId] = st
        setMcpStates(map)
      })
      .catch(() => {})

    void window.aritsia.mcp
      .detectShells()
      .then((shells) => {
        if (Array.isArray(shells) && shells.length > 0) setAvailableShells(shells)
      })
      .catch(() => {})
  }, [])

  const updateMcpById = (id: string, updater: (prev: McpServerConfig) => McpServerConfig) => {
    setMcpServers((prev) => prev.map((s) => (s.id === id ? updater(s) : s)))
  }

  // Dedicated Save button for inline MCP drawer (matching Model drawer pattern)
  const handleSaveMcpServer = async () => {
    await updateSettings({ mcpServers })
    try {
      const states = await window.aritsia.mcp.syncServers(mcpServers)
      const map: Record<string, McpServerRuntimeState> = {}
      for (const st of states) map[st.serverId] = st
      setMcpStates(map)
    } catch {
      // non-fatal
    }
    showToast(t(locale, 'savedToast'))
  }

  const handleImportMcpb = async () => {
    const filePath = await window.aritsia.dialog.pickMcpbFile()
    if (!filePath) return
    if (window.aritsia.mcp.inspectMcpb) {
      try {
        const info = await window.aritsia.mcp.inspectMcpb(filePath)
        setPendingMcpbInspect({ filePath, info })
        return
      } catch (err) {
        showToast(
          t(locale, 'mcpImportError', {
            error: err instanceof Error ? err.message : String(err)
          })
        )
        return
      }
    }
    await confirmImportMcpb(filePath)
  }

  const confirmImportMcpb = async (filePath: string) => {
    setPendingMcpbInspect(null)
    setImportingMcpb(true)
    try {
      const imported = await window.aritsia.mcp.importMcpb(filePath)
      setMcpServers((prev) => [...prev, imported])
      setExpandedMcpId(imported.id)
      showToast(t(locale, 'mcpImportSuccess', { name: imported.displayName || imported.name }))
    } catch (err) {
      showToast(
        t(locale, 'mcpImportError', {
          error: err instanceof Error ? err.message : String(err)
        })
      )
    } finally {
      setImportingMcpb(false)
    }
  }

  const handleAddCustomMcp = () => {
    const id = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
    const next: McpServerConfig = {
      id,
      name: `custom-mcp-${mcpServers.length + 1}`,
      enabled: true,
      source: 'custom',
      command: 'npx',
      terminalShell: defaultPlatformShell,
      args: [{ id: `arg_${Date.now()}`, option: '-y', value: '' }],
      env: [{ id: `env_${Date.now()}`, key: '', value: '' }]
    }
    setMcpServers((prev) => [...prev, next])
    setExpandedMcpId(id)
  }

  const handleDeleteMcp = (id: string) => {
    setMcpServers((prev) => prev.filter((s) => s.id !== id))
    if (expandedMcpId === id) setExpandedMcpId('')
  }

  const handleTestMcp = async (srv: McpServerConfig) => {
    setTestingMcpId(srv.id)
    try {
      const state = await window.aritsia.mcp.testServer(srv)
      setMcpStates((prev) => ({ ...prev, [srv.id]: state }))
    } finally {
      setTestingMcpId(null)
    }
  }

  const handleCopyCmd = (id: string, cmd: string) => {
    void navigator.clipboard.writeText(cmd)
    setCopiedCmdId(id)
    setTimeout(() => setCopiedCmdId((cur) => (cur === id ? null : cur)), 1600)
  }

  return {
    mcpServers,
    inspection: { pendingMcpbInspect, setPendingMcpbInspect, confirmImportMcpb },
    list: {
      expandedMcpId, setExpandedMcpId, mcpStates, importingMcpb,
      handleImportMcpb, handleAddCustomMcp, handleDeleteMcp
    },
    editor: {
      defaultPlatformShell, updateMcpById, handleSaveMcpServer, availableShells,
      testingMcpId, handleTestMcp, copiedCmdId, handleCopyCmd
    }
  }
}

export type McpSettings = ReturnType<typeof useMcpSettings>
