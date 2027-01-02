import { t as tr } from '../../i18n'
import type { FileRef } from '../../types'
import { SourceVersion } from './TaskOutput'
import { Check, CornerUpLeft } from '../../icons'
import { skinFor } from '../appearance/design'
import { Modal } from '../../shared'
import { useAppearance, DotMark } from '../appearance'
import { Hemisphere } from '../appearance/Hemisphere'

type Props = {
  selection?: FileRef
  output: string
  name?: string
  branch?: string
  role: string
  sources: FileRef[]
  busy: boolean
  error: string
  back: () => void
  accept: () => void
}
function Passage({ caption, refFile }: { caption: string; refFile: FileRef }) {
  return (
    <section className="dm-passage">
      <h4>
        {caption}
        {refFile.page ? tr(' · 第 {page} 页', { page: refFile.page }) : ''}
      </h4>
      <small>{refFile.path}</small>
      {refFile.version && <SourceVersion value={refFile.version} />}
      <blockquote className="ag-quote" tabIndex={0} aria-label={caption}>
        {refFile.quote || tr('没有可显示的摘录，请返回核对原件。')}
      </blockquote>
    </section>
  )
}
export function Adoption({
  selection,
  output,
  name,
  branch,
  role,
  sources,
  busy,
  error,
  back,
  accept,
}: Props) {
  const { look, timing, reduce } = useAppearance()
  return (
    <Modal
      title={selection ? tr('将本段建议登记到原案？') : tr('确认写入原案工作记录？')}
      close={back}
      blocked={busy}
      wide={!!selection}
    >
      <div className="ag-confirm dm-adoption" aria-busy={busy}>
        <div className="sa-scroll dm-proof">
          <Hemisphere
            active={true}
            skin={skinFor(look)}
            signal={busy}
            timing={reduce || timing === 'still' ? 'still' : 'brief'}
          />
          <div className="dm-decision" role="status">
            <DotMark size={17} />
            <span>{busy ? tr('正在登记') : tr('本人复核')}</span>
            <span>02 / 02</span>
          </div>
          <dl>
            <div>
              <dt>{tr('案卷')}</dt>
              <dd>{name || tr('案件不可用')}</dd>
            </div>
            <div>
              <dt>{tr('程序')}</dt>
              <dd>
                {branch || tr('程序待核')} · {role}
              </dd>
            </div>
            {!selection && (
              <div>
                <dt>{tr('来源')}</dt>
                <dd className="dm-context">
                  {tr('{n} 处来源', { n: sources.length })}
                  <p>
                    {tr(
                      '此处仅显示任务已记录的来源，不能据此确定交办时的完整选材；缺少摘录也不能判断材料是否被读取。',
                    )}
                  </p>
                  {sources.length === 0 && <p>{tr('任务记录未提供来源快照。')}</p>}
                  {sources.map((s, i) => (
                    <section className="dm-passage" key={i}>
                      <small>{s.path}</small>
                      <p>
                        {typeof s.page === 'number' && Number.isSafeInteger(s.page) && s.page > 0
                          ? tr('物理第 {page} 页', { page: s.page })
                          : tr('未提供物理页码')}
                      </p>
                      <p>
                        {tr('记录的来源版本')}：{s.version?.trim() ? s.version : tr('未提供来源版本')}
                      </p>
                      <blockquote className="ag-quote" tabIndex={0} aria-label={tr('来源摘录')}>
                        {s.quote?.trim() ? s.quote : tr('未提供来源摘录')}
                      </blockquote>
                    </section>
                  ))}
                </dd>
              </div>
            )}{' '}
          </dl>
          {selection ? (
            <>
              <div className="dm-passages">
                <Passage caption={tr('原稿选段')} refFile={selection} />
                {sources.map((source, i) => (
                  <Passage key={i} caption={source.page ? tr('原页摘录') : tr('来源摘录')} refFile={source} />
                ))}
              </div>
              <p>{tr('只登记建议和依据，工作稿保持原样。本人改稿并保存后，再回这项任务核对改动。')}</p>
            </>
          ) : (
            <>
              {sources.length > 0 && (
                <p>{tr('以上是任务记录的来源快照，并非当前原文；请返回任务详情核对原件。')}</p>
              )}
              <p>{tr('将结果和来源登记到此程序。案情或来源变化时，需要退回重跑。')}</p>
            </>
          )}
          {output && (
            <details>
              <summary>{tr('查看本次助理结果')}</summary>
              <div className="ag-quote" tabIndex={0}>
                {output}
              </div>
            </details>
          )}
        </div>
        {error && (
          <p role="alert" className="dm-proof-error">
            {error}
          </p>
        )}
        <footer className="sa-actions">
          <button type="button" data-focus="" disabled={busy} onClick={back}>
            <CornerUpLeft size={15} /> {tr('返回')}
          </button>
          <button type="button" className="ag-primary" disabled={busy || !name || !branch} onClick={accept}>
            {!busy && <Check size={15} />}
            {busy ? tr('正在写入…') : selection ? tr('确认登记建议') : tr('确认写入')}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
