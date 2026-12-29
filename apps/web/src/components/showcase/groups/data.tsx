'use client';

import {
  Money,
  Table,
  TableBody,
  TableCell,
  TableFoot,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { departmentCosts, departmentTotal, foundationText as f } from '../data/foundation';
import { PeopleTable } from '../people-table';
import { RegisterTable } from '../register-table';
import { Specimen } from '../specimen';

export function DataGroup() {
  const t = useTranslations('showcase.g.data');
  return (
    <div className="flex flex-col gap-10">
      <Specimen title={t('title')} description={t('description')} notes={t('notes')}>
        <PeopleTable />
      </Specimen>
      <Specimen title={f.register.title} description={f.register.description}>
        <RegisterTable />
      </Specimen>
      <Specimen title={f.table.title} description={f.table.description}>
        <Table label={f.table.label} pinFirstColumn>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{f.table.cols.department}</TableHeaderCell>
              <TableHeaderCell align="right">{f.table.cols.people}</TableHeaderCell>
              <TableHeaderCell align="right">{f.table.cols.net}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {departmentCosts.map((row) => (
              <TableRow key={row.name}>
                <TableCell header>{row.name}</TableCell>
                <TableCell align="right">{row.people}</TableCell>
                <TableCell align="right">
                  <Money value={row.net} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFoot>
            <TableRow>
              <TableCell header>{f.table.total}</TableCell>
              <TableCell align="right">{departmentTotal.people}</TableCell>
              <TableCell align="right">
                <Money value={departmentTotal.net} />
              </TableCell>
            </TableRow>
          </TableFoot>
        </Table>
      </Specimen>
      <Specimen title={t('loading')} description={t('loadingHint')}>
        <PeopleTable loading />
      </Specimen>
    </div>
  );
}
