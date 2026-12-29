'use client'

import React, { useEffect, useState, useRef, useCallback } from 'react'
import { io, Socket } from 'socket.io-client'
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts'

type TrendRange = 'daily' | 'weekly' | 'monthly'

interface TrendPoint {
  date?: string
  time: string
  volume: number
  count?: number
  alerts: number
}

function getSocketBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_BACKEND_URL) {
    return process.env.NEXT_PUBLIC_BACKEND_URL
  }
  if (typeof window !== 'undefined') {
    const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:'
    return `${protocol}//${window.location.hostname}:4005`
  }
  return 'http://localhost:4005'
}

export default function ActivityChart() {
  const [data, setData] = useState<TrendPoint[]>([])
  const [range, setRange] = useState<TrendRange>('daily')
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<'connecting' | 'live' | 'offline'>('connecting')
  const [size, setSize] = useState({ width: 0, height: 0 })
  const containerRef = useRef<HTMLDivElement>(null)
  const socketRef = useRef<Socket | null>(null)
  const pendingRef = useRef({ volume: 0, alerts: 0 })

  const fetchTrends = useCallback(async (targetRange: TrendRange) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/dashboard/activity-trends?range=${targetRange}`, {
        cache: 'no-store',
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const payload = await res.json()
      if (Array.isArray(payload?.points)) {
        setData(payload.points)
      }
    } catch (err) {
      console.error('Failed to load activity trends:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  // Measure container reliably to prevent Recharts -1 size warnings
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      const w = Math.floor(rect.width)
      const h = Math.floor(rect.height)
      setSize(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Initialize range from URL query param and listen to parent dashboard range changes
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const initial = (params.get('range') || 'daily').toLowerCase()
    const validRange: TrendRange =
      initial === 'weekly' || initial === 'monthly' || initial === 'daily' ? initial : 'daily'
    setRange(validRange)

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'trend:range') {
        const next = String(event.data.range || '').toLowerCase()
        if (next === 'daily' || next === 'weekly' || next === 'monthly') {
          setRange(next)
        }
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Fetch real aggregated data whenever range changes
  useEffect(() => {
    fetchTrends(range)
  }, [range, fetchTrends])

  // Connect directly to Socket.io backend using socket.io-client
  useEffect(() => {
    const socketUrl = getSocketBaseUrl()
    const socket = io(socketUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    })

    socketRef.current = socket

    socket.on('connect', () => setStatus('live'))
    socket.on('disconnect', () => setStatus('offline'))
    socket.on('connect_error', () => setStatus('offline'))
    socket.io.on('reconnect_attempt', () => setStatus('connecting'))

    socket.on('transaction:saved', (tx: any) => {
      pendingRef.current.volume += (Number(tx?.amount_usd) || 0) / 1000
    })

    socket.on('alert:new', () => {
      pendingRef.current.alerts += 1
    })

    const flushInterval = setInterval(() => {
      const vol = Math.round(pendingRef.current.volume * 10) / 10
      const alerts = pendingRef.current.alerts
      if (vol === 0 && alerts === 0) return

      pendingRef.current = { volume: 0, alerts: 0 }

      setData(prev => {
        if (!prev.length) return prev
        const next = [...prev]
        const last = next[next.length - 1]
        next[next.length - 1] = {
          ...last,
          volume: Math.round((Number(last.volume || 0) + vol) * 10) / 10,
          alerts: Number(last.alerts || 0) + alerts,
          count: Number(last.count || 0) + (vol > 0 ? 1 : 0),
        }
        return next
      })
    }, 3000)

    return () => {
      clearInterval(flushInterval)
      socket.disconnect()
      socketRef.current = null
    }
  }, [])

  const CustomTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null
    return (
      <div
        style={{
          background: 'rgba(15, 23, 42, 0.92)',
          color: '#f8fafc',
          borderRadius: 8,
          padding: '8px 12px',
          fontSize: 12,
          border: '1px solid rgba(148,163,184,0.2)',
          boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
        }}
      >
        <p style={{ color: '#94a3b8', marginBottom: 4, fontSize: 11 }}>{label}</p>
        <p style={{ color: '#10b981', margin: 0 }}>Volume: <b>${payload[0]?.value ?? 0}K</b></p>
        <p style={{ color: '#ef4444', margin: 0 }}>Anomalies: <b>{payload[1]?.value ?? 0}</b></p>
      </div>
    )
  }

  const badgeColor =
    status === 'live' ? '#10b981' : status === 'connecting' ? '#f59e0b' : '#ef4444'
  const badgeText =
    status === 'live' ? 'LIVE' : status === 'connecting' ? 'CONNECTING…' : 'OFFLINE'

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100vh',
        minWidth: 0,
        minHeight: 160,
        background: 'transparent',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Connection indicator */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          right: 12,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: '0.04em',
          color: badgeColor,
        }}
      >
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: badgeColor,
            display: 'inline-block',
            boxShadow: status === 'live' ? '0 0 6px #10b981' : 'none',
          }}
        />
        {badgeText}
      </div>

      {size.width > 0 && size.height > 0 && (
        <AreaChart
          width={size.width}
          height={size.height}
          data={data}
          margin={{ top: 18, right: 16, left: -12, bottom: 0 }}
        >
          <defs>
            <linearGradient id="gVolume" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
              <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="gAlerts" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#ef4444" stopOpacity={0.35} />
              <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
            </linearGradient>
          </defs>

          <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />

          <XAxis
            dataKey="time"
            tick={{ fontSize: 9, fill: '#94a3b8' }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
          />
          <YAxis
            yAxisId="left"
            tick={{ fontSize: 9, fill: '#94a3b8' }}
            tickLine={false}
            axisLine={false}
            tickFormatter={v => `$${v}K`}
          />
          <YAxis
            yAxisId="right"
            orientation="right"
            allowDecimals={false}
            tick={{ fontSize: 9, fill: '#ef4444' }}
            tickLine={false}
            axisLine={false}
            width={28}
          />

          <Tooltip content={<CustomTooltip />} />

          <Legend
            iconType="circle"
            iconSize={8}
            wrapperStyle={{ fontSize: 10, paddingTop: 4 }}
          />

          <Area
            yAxisId="left"
            type="monotone"
            dataKey="volume"
            name="Volume ($K)"
            stroke="#10b981"
            strokeWidth={2}
            fill="url(#gVolume)"
            isAnimationActive={false}
            dot={false}
          />
          <Area
            yAxisId="right"
            type="monotone"
            dataKey="alerts"
            name="Anomalies"
            stroke="#ef4444"
            strokeWidth={2}
            fill="url(#gAlerts)"
            isAnimationActive={false}
            dot={false}
          />
        </AreaChart>
      )}

      {loading && data.length === 0 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
            color: '#64748b',
          }}
        >
          Loading activity trends…
        </div>
      )}

      <style>{`
        html, body {
          background: transparent !important;
          background-color: transparent !important;
          color-scheme: dark;
          margin: 0;
          padding: 0;
          overflow: hidden;
        }
        body::before, body::after {
          display: none !important;
        }
      `}</style>
    </div>
  )
}
