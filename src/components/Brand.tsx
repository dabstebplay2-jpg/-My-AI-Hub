import mark from '../../assets/preparation-mark.png';

/** Project assets stay bundled and work offline in the native WebView. */
export function BrandMark({className=''}:{className?:string}) {
  return <img className={`brand-mark ${className}`} src={mark} alt="" aria-hidden="true" draggable={false}/>;
}
export function Daba({className=''}:{className?:string}) {
  return <img className={`daba ${className}`} src={mark} alt="" aria-hidden="true" draggable={false}/>;
}
