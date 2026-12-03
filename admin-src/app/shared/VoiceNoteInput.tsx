export function VoiceNoteInput({id,label,value,onChange,maxLength,disabled=false,required=false,minLength,rows,dataField}: {
  id:string;label:string;value:string;onChange:(value:string)=>void;maxLength:number;disabled?:boolean;required?:boolean;minLength?:number;rows?:number;dataField?:string;
}) {
  return <>
    <label htmlFor={id}>{label}</label>
    <textarea id={id} data-field={dataField} maxLength={maxLength} minLength={minLength} rows={rows} required={required} value={value} disabled={disabled} onChange={event=>onChange(event.target.value)} aria-describedby={`${id}-voice-help`} />
    <p id={`${id}-voice-help`}>Type, or use your device keyboard's dictation if available. Dictation and microphone permissions depend on your device and keyboard provider. Review and correct the text before saving.</p>
  </>;
}
