'use client';

import { cn, useIsPhone } from '@solarhr/ui';
import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import type { AlignmentNode } from '../hooks';
import { ConfidenceBadge, GoalProgress, LevelBadge } from './goal-parts';

/**
 * The company's goals with the department goals aligned to them and the personal goals aligned to
 * those, as a tree that opens and closes. Each branch has its own button that shows or hides what is
 * aligned below it (the goal's name stays a link of its own, never inside another control); the
 * company and department levels start open, except on a phone, where department goals start closed
 * so the first screen shows the company and its departments.
 */
export function AlignmentTree({ nodes }: { nodes: AlignmentNode[] }) {
  const t = useTranslations('performanceGoals.tree');
  const phone = useIsPhone();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const onToggle = (id: string, open: boolean) =>
    setToggled((current) => (current[id] === open ? current : { ...current, [id]: open }));
  return (
    <ul aria-label={t('label')} className="flex flex-col gap-2" data-testid="alignment-tree">
      {nodes.map((node) => (
        <TreeNode
          key={node.goal.id}
          node={node}
          phone={phone}
          toggled={toggled}
          onToggle={onToggle}
        />
      ))}
    </ul>
  );
}

function TreeNode({
  node,
  phone,
  toggled,
  onToggle,
}: {
  node: AlignmentNode;
  phone: boolean;
  toggled: Record<string, boolean>;
  onToggle: (id: string, open: boolean) => void;
}) {
  const t = useTranslations('performanceGoals.tree');
  const goal = node.goal;
  const hasChildren = node.children.length > 0;
  const defaultOpen = goal.level === 'company' || (goal.level === 'department' && !phone);
  const open = toggled[goal.id] ?? defaultOpen;
  const who = [goal.ownerName, goal.departmentName].filter(Boolean).join(' · ');

  const body = (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 md:flex-row md:items-center md:gap-4">
      <div className="min-w-0 flex-1">
        <Link
          href={`/staff/performance/goals/${goal.id}`}
          data-testid="tree-goal"
          className="inline-block min-h-6 break-words text-body font-medium hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {goal.title}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <LevelBadge level={goal.level} />
          <ConfidenceBadge confidence={goal.confidence} />
          {who && <span className="text-callout text-text-2">{who}</span>}
        </div>
      </div>
      <div className="min-w-0 md:w-64">
        <GoalProgress pct={goal.progressPct} />
        {node.rollupPct !== null && (
          <p className="num mt-0.5 text-callout text-text-2" data-testid="tree-rollup">
            {t('rollup', { pct: node.rollupPct })}
          </p>
        )}
      </div>
    </div>
  );

  if (!hasChildren) {
    return (
      <li
        className="flex items-start gap-2 rounded-card border border-border bg-surface px-3 py-2"
        data-testid="tree-node"
        data-level={goal.level}
      >
        <span aria-hidden="true" className="size-10 shrink-0" />
        {body}
      </li>
    );
  }

  return (
    <li
      className="rounded-card border border-border bg-surface"
      data-testid="tree-node"
      data-level={goal.level}
    >
      <div className="flex items-start gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={open}
          aria-label={t('toggle', { title: goal.title })}
          onClick={() => onToggle(goal.id, !open)}
          className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-control text-text-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronRight aria-hidden="true" className={cn('size-5', open && 'rotate-90')} />
        </button>
        {body}
      </div>
      {open && (
        <ul className="flex flex-col gap-2 border-t border-border p-2 md:pl-8">
          {node.children.map((child) => (
            <TreeNode
              key={child.goal.id}
              node={child}
              phone={phone}
              toggled={toggled}
              onToggle={onToggle}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
