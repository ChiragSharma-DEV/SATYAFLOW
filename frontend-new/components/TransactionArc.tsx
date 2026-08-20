'use client'
import React, { useEffect } from 'react';
import { motion } from 'framer-motion';

interface TransactionArcProps {
  id: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
  onComplete: (id: string) => void;
  onArrival: (id: string, end: { x: number; y: number }) => void;
}

const TransactionArc: React.FC<TransactionArcProps> = ({ id, start, end, onComplete, onArrival }) => {
  // Calculate relative control point for Quadratic Bezier (the "arc" effect)
  const midX = (start.x + end.x) / 2;
  const midY = (start.y + end.y) / 2;
  
  // Distance between points to scale the arc height
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  
  // Offset control point perpendicularly by 25% of distance
  const curvature = 0.25;
  const controlX = midX - dy * curvature;
  const controlY = midY + dx * curvature;
  
  const pathData = `M ${start.x} ${start.y} Q ${controlX} ${controlY} ${end.x} ${end.y}`;

  useEffect(() => {
    // Notify about arrival slightly before the end of the line animation
    const arrivalTimer = setTimeout(() => {
      onArrival(id, end);
    }, 1200);

    // Self-destruct after animation
    const completionTimer = setTimeout(() => {
      onComplete(id);
    }, 2000);

    return () => {
      clearTimeout(arrivalTimer);
      clearTimeout(completionTimer);
    };
  }, [id, end, onComplete, onArrival]);

  return (
    <motion.path
      d={pathData}
      fill="none"
      stroke="#FF0000"
      strokeWidth="3"
      strokeLinecap="round"
      filter="url(#glow)"
      initial={{ pathLength: 0, opacity: 0 }}
      animate={{ pathLength: 1, opacity: [0, 1, 1, 0] }}
      transition={{ 
        duration: 1.8, 
        ease: "easeInOut",
        times: [0, 0.2, 0.8, 1] 
      }}
      className="drop-shadow-[0_0_10px_rgba(255,0,0,0.8)]"
    />
  );
};

export default TransactionArc;
